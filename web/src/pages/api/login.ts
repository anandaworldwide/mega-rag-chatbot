import { NextApiRequest, NextApiResponse } from "next";
import bcrypt from "bcryptjs";
import Cookies from "cookies";
import jwt from "jsonwebtoken";
import cors, { runMiddleware } from "@/utils/server/corsMiddleware";
import { genericRateLimiter, deleteRateLimitCounter } from "@/utils/server/genericRateLimiter";
import { isDevelopment } from "@/utils/env";
import validator from "validator";
import { withApiMiddleware } from "@/utils/server/apiMiddleware";
import { db } from "@/services/firebase";
import { getUsersCollectionName } from "@/utils/server/firestoreUtils";
import { firestoreGet } from "@/utils/server/firestoreRetryUtils";
import { getLoginBlacklistGate } from "@/utils/server/blacklist";
import { writeAuditLog } from "@/utils/server/auditLog";
import { clearLibraryAccessCookies } from "@/utils/server/libraryAccess";

/**
 * Allow only same-origin path redirects. Reject protocol-relative URLs
 * (`//host`), backslashes, control characters, and absolute URLs.
 * Decode before the check so `%2F%2Fhost` cannot bypass the rule.
 */
function sanitizeLoginRedirect(redirect: unknown): string | null {
  if (redirect == null || redirect === "") {
    return "/";
  }
  if (typeof redirect !== "string") {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(redirect.trim());
  } catch {
    return null;
  }

  if (!decoded || decoded === "/") {
    return "/";
  }
  if (/[\0\r\n\t\\]/.test(decoded)) {
    return null;
  }
  if (!decoded.startsWith("/") || decoded.startsWith("//")) {
    return null;
  }
  try {
    const parsed = new URL(decoded, "https://login.invalid");
    if (parsed.protocol !== "https:" || parsed.host !== "login.invalid") {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
  } catch {
    return null;
  }
  return decoded;
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  await runMiddleware(req, res, cors);

  if (req.method === "OPTIONS") {
    res.status(200).end();
    return;
  }

  if (req.method === "POST") {
    // Apply rate limiting
    const isAllowed = await genericRateLimiter(req, res, {
      windowMs: 15 * 60 * 1000, // 15 minutes
      max: 8, // 8 requests per 15 minutes
      name: "login",
    });

    if (!isAllowed) return;

    const { email, password, redirect } = req.body;

    // Input validation
    if (typeof email !== "string" || !validator.isEmail(email)) {
      return res.status(400).json({ message: "Invalid email" });
    }
    if (typeof password !== "string" || validator.isEmpty(password)) {
      return res.status(400).json({ message: "Invalid password" });
    }
    if (!validator.isLength(password, { min: 6, max: 100 })) {
      return res.status(400).json({ message: "Invalid password length" });
    }
    const sanitizedRedirect = sanitizeLoginRedirect(redirect);
    if (sanitizedRedirect === null) {
      console.log("Invalid redirect URL:", redirect);
      return res.status(400).json({ message: "Invalid redirect URL" });
    }

    // Sanitize inputs
    const sanitizedEmail = email.toLowerCase().trim();
    const sanitizedPassword = password.trim();

    console.log("Received login request for email:", sanitizedEmail, "with redirect:", sanitizedRedirect);

    const siteIdLogin = process.env.SITE_ID;
    if (siteIdLogin) {
      const gate = await getLoginBlacklistGate(sanitizedEmail, siteIdLogin);
      if (gate.listed) {
        await writeAuditLog(req, "blacklist_block", sanitizedEmail, { endpoint: "login" });
        return res.status(403).json({ message: "Access denied. Please contact your administrator." });
      }
      if (gate.unavailable) {
        await writeAuditLog(req, "blacklist_unavailable", sanitizedEmail, { endpoint: "login" });
        return res.status(503).json({ message: "Login is temporarily unavailable" });
      }
    }

    if (!db) {
      return res.status(503).json({ message: "Database not available" });
    }

    const usersCol = getUsersCollectionName();
    const userDocRef = db.collection(usersCol).doc(sanitizedEmail);

    try {
      const userSnap = await firestoreGet(userDocRef, "user login", sanitizedEmail);
      if (!userSnap.exists) {
        return res.status(401).json({ message: "Invalid credentials" });
      }

      const userData = userSnap.data() as any;
      if (userData.inviteStatus !== "accepted" || userData.role === "inactive") {
        return res.status(401).json({ message: "Account not activated" });
      }

      if (!userData.passwordHash) {
        return res.status(400).json({ message: "Password not set" });
      }

      const match = await bcrypt.compare(sanitizedPassword, userData.passwordHash);
      if (!match) {
        return res.status(403).json({ message: "Invalid credentials" });
      }

      // Generate JWT
      const jwtSecret = process.env.SECURE_TOKEN;
      if (!jwtSecret) {
        return res.status(500).json({ message: "Server configuration error" });
      }

      const tokenPayload = {
        client: "web",
        email: sanitizedEmail,
        role: userData.role,
        entitlements: userData.entitlements || {},
        site: process.env.SITE_ID || "default",
      };
      // Use 180 days expiry to match other login endpoints (magicLogin, loginWithPassword)
      const jwtToken = jwt.sign(tokenPayload, jwtSecret, {
        expiresIn: "180d",
        algorithm: "HS256",
        issuer: "mega-rag-chatbot",
        audience: "mega-rag-chatbot-users",
      });

      const isSecure = req.headers["x-forwarded-proto"] === "https" || !isDevelopment();
      const cookies = new Cookies(req, res, { secure: isSecure });

      cookies.set("authToken", jwtToken, {
        httpOnly: true,
        secure: isSecure,
        maxAge: 180 * 24 * 60 * 60 * 1000, // 180 days
        sameSite: "lax",
        path: "/",
      });
      cookies.set("hasSession", "1", {
        httpOnly: false,
        secure: isSecure,
        maxAge: 180 * 24 * 60 * 60 * 1000, // 180 days
        sameSite: "lax",
        path: "/",
      });
      clearLibraryAccessCookies(cookies);

      // Delete the rate limit counter after successful login
      await deleteRateLimitCounter(req, "login");

      return res.status(200).json({ message: "Authenticated", redirect: sanitizedRedirect });
    } catch (err) {
      console.error("Login error:", err);
      return res.status(500).json({ message: "Server error" });
    }
  } else {
    res.status(405).json({ message: "Method not allowed" });
  }
}

export default withApiMiddleware(handler, { skipAuth: true });
