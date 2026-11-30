import { NextApiRequest, NextApiResponse } from "next";
import { s3Client } from "@/utils/server/awsConfig";
import { GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { genericRateLimiter } from "@/utils/server/genericRateLimiter";
import { JwtPayload, verifyToken } from "@/utils/server/jwtUtils";
import { getAnswersCollectionName } from "@/utils/server/firestoreUtils";
import { db } from "@/services/firebase";
import {
  getSiteIdForPublicS3Prefix,
  hasForbiddenS3KeyShape,
  isAllowedSitePublicS3Key,
  isOtherSitePublicKey,
} from "@/utils/server/sitePublicS3Key";

// Valid audio file extensions and MIME types
const VALID_AUDIO_EXTENSIONS = [".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"];
const VALID_AUDIO_MIME_TYPES = [
  "audio/mpeg",
  "audio/wav",
  "audio/wave",
  "audio/x-wav",
  "audio/mp4",
  "audio/aac",
  "audio/ogg",
  "audio/flac",
  "audio/x-flac",
];
const MAX_AUDIO_S3_KEY_LENGTH = 1024;

function isSafeS3KeySegment(segment: string): boolean {
  return segment.length > 0 && segment !== "." && segment !== "..";
}

function constructAudioS3Key(audioS3Key: string, library: unknown): string | null {
  if (audioS3Key.length === 0 || audioS3Key.length > MAX_AUDIO_S3_KEY_LENGTH) {
    return null;
  }
  if (/[\0\\]/.test(audioS3Key)) {
    return null;
  }

  let fullS3Key = audioS3Key;
  if (library && typeof library === "string" && !audioS3Key.includes("/")) {
    if (library.length === 0 || library.length > 128 || /[\0\\/]/.test(library) || library.includes("..")) {
      return null;
    }
    fullS3Key = `public/audio/${library.toLowerCase()}/${audioS3Key}`;
  } else if (!audioS3Key.startsWith("public/audio/")) {
    fullS3Key = `public/audio/${audioS3Key}`;
  }

  if (fullS3Key.length > MAX_AUDIO_S3_KEY_LENGTH) {
    return null;
  }
  const segments = fullS3Key.split("/");
  if (!segments.every(isSafeS3KeySegment)) {
    return null;
  }
  if (segments[0] !== "public" || segments[1] !== "audio") {
    return null;
  }
  return fullS3Key;
}

function isAllowedAudioContentType(contentType: string): boolean {
  const normalized = contentType.split(";")[0].trim().toLowerCase();
  return (
    VALID_AUDIO_MIME_TYPES.includes(normalized) ||
    normalized === "binary/octet-stream" ||
    normalized === "application/octet-stream"
  );
}

function inferAudioContentTypeFromKey(key: string): string {
  const lower = key.toLowerCase();
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".m4a")) return "audio/mp4";
  if (lower.endsWith(".aac")) return "audio/aac";
  if (lower.endsWith(".ogg")) return "audio/ogg";
  if (lower.endsWith(".flac")) return "audio/flac";
  return "audio/mpeg";
}

function resolveAudioContentType(s3ContentType: string | undefined, key: string): string {
  if (s3ContentType && s3ContentType.trim()) {
    return s3ContentType;
  }
  return inferAudioContentTypeFromKey(key);
}

/**
 * Generates a signed URL for audio file access from S3 with security validation
 * @param audioS3Key - The S3 key for the audio file (e.g., "public/audio/library/filename.mp3")
 * @returns Promise<string> - The signed URL for accessing the audio file
 */
async function getS3AudioSignedUrl(audioS3Key: string): Promise<string> {
  try {
    // Get bucket name from environment variables
    const bucketName = process.env.NEXT_PUBLIC_S3_BUCKET_NAME || "ananda-chatbot";

    // Create the GetObjectCommand for the audio file
    const command = new GetObjectCommand({
      Bucket: bucketName,
      Key: audioS3Key,
    });

    // Generate signed URL with 4-hour expiration (shorter than PDF for security)
    const signedUrl = await getSignedUrl(s3Client, command, {
      expiresIn: 4 * 60 * 60, // 4 hours in seconds
    });

    return signedUrl;
  } catch (error) {
    console.error("Error generating signed URL for audio:", error);
    throw new Error("Failed to generate audio access URL");
  }
}

function audioSourcesContainKey(sourcesValue: unknown, s3Key: string): boolean {
  if (!sourcesValue) return false;
  const sources = Array.isArray(sourcesValue) ? sourcesValue : JSON.parse((sourcesValue as string) || "[]");
  const requestedFilename = s3Key.replace(/^public\/audio\//, "");

  return sources.some((src: { s3Key?: string; metadata?: { filename?: string } }) => {
    const srcS3Key = src.s3Key;
    const srcFilename = src.metadata?.filename;
    return (
      srcS3Key === s3Key ||
      srcS3Key === requestedFilename ||
      srcFilename === requestedFilename ||
      srcFilename === s3Key
    );
  });
}

async function loadAnswerDocumentData(docId: string): Promise<Record<string, unknown> | null> {
  if (!db) return null;
  const snap = await db.collection(getAnswersCollectionName()).doc(docId).get();
  if (!snap.exists) return null;
  return (snap.data() as Record<string, unknown> | undefined) ?? null;
}

async function validateShareAccess(docId: string, s3Key: string): Promise<boolean> {
  try {
    const data = await loadAnswerDocumentData(docId);
    if (!data) return false;
    return audioSourcesContainKey(data.sources, s3Key);
  } catch (_error) {
    return false;
  }
}

async function validateDocumentAccess(docId: string, uuid: string, s3Key: string): Promise<boolean> {
  try {
    const data = await loadAnswerDocumentData(docId);
    if (!data) return false;
    if (typeof data.uuid !== "string" || data.uuid !== uuid) return false;
    return audioSourcesContainKey(data.sources, s3Key);
  } catch (_error) {
    return false;
  }
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  // Only allow POST requests
  if (req.method !== "POST") {
    return res.status(405).json({ message: "Method not allowed" });
  }

  try {
    // Apply rate limiting
    const rateLimitPassed = await genericRateLimiter(req, res, {
      windowMs: 60 * 1000, // 1 minute
      max: 20, // 20 requests per minute (higher than PDF since audio is streamed)
      name: "audio_access",
    });

    if (!rateLimitPassed) {
      return; // Rate limit response already sent
    }

    // Extract audio S3 key, library, uuid, and optional docId (for share access)
    const { audioS3Key, library, uuid, docId } = req.body;

    if (!audioS3Key || typeof audioS3Key !== "string") {
      return res.status(400).json({ message: "Invalid audio S3 key" });
    }

    // Check for JWT authentication. An anonymous web JWT is not login access.
    const authHeader = req.headers.authorization;
    let decodedToken: JwtPayload | null = null;
    let isAuthenticated = false;

    if (authHeader && authHeader.startsWith("Bearer ")) {
      const token = authHeader.substring(7);
      try {
        const decoded = verifyToken(token);
        if (decoded && !token.includes("placeholder")) {
          decodedToken = decoded;
          isAuthenticated = Boolean(decoded.email);
        }
      } catch (_error) {
        // Token invalid, continue as anonymous
      }
    }

    // For logged-in users, require UUID
    if (isAuthenticated && (!uuid || typeof uuid !== "string" || uuid.length !== 36)) {
      return res.status(400).json({ message: "Invalid or missing UUID" });
    }

    const siteId = getSiteIdForPublicS3Prefix();
    if (hasForbiddenS3KeyShape(audioS3Key) || isOtherSitePublicKey(audioS3Key, siteId)) {
      return res.status(403).json({ message: "Access denied: invalid audio key" });
    }

    const fullS3Key = constructAudioS3Key(audioS3Key, library);
    if (!fullS3Key) {
      return res.status(400).json({ message: "Invalid audio S3 key" });
    }

    // Security validation: Ensure the key appears to be an audio file
    const hasValidExtension = VALID_AUDIO_EXTENSIONS.some((ext) => fullS3Key.toLowerCase().endsWith(ext));

    if (!hasValidExtension) {
      console.warn(`Rejected non-audio file request: ${fullS3Key}`);
      return res.status(400).json({
        message: "Invalid file type - audio files only",
        validExtensions: VALID_AUDIO_EXTENSIONS,
      });
    }

    if (!isAllowedSitePublicS3Key(fullS3Key, siteId)) {
      return res.status(403).json({ message: "Access denied: invalid audio key" });
    }

    // Every caller must prove share access or ownership of the requested doc.
    if (!docId || typeof docId !== "string") {
      return res.status(403).json({ message: "Access denied: document ID required" });
    }

    const loginUuid = typeof decodedToken?.uuid === "string" ? decodedToken.uuid : uuid;
    const hasShareAccess = await validateShareAccess(docId, fullS3Key);
    const hasDocAccess =
      isAuthenticated && typeof loginUuid === "string"
        ? await validateDocumentAccess(docId, loginUuid, fullS3Key)
        : false;

    if (!hasShareAccess && !hasDocAccess) {
      return res.status(403).json({ message: "Access denied to audio file" });
    }

    // Additional security: Verify the file exists and is actually an audio file in S3
    const bucketName = process.env.NEXT_PUBLIC_S3_BUCKET_NAME || "ananda-chatbot";

    try {
      const headCommand = new HeadObjectCommand({
        Bucket: bucketName,
        Key: fullS3Key,
      });
      const headResponse = await s3Client.send(headCommand);

      // Missing S3 ContentType: infer from the key extension, else audio/mpeg.
      const effectiveType = resolveAudioContentType(headResponse.ContentType, fullS3Key);
      if (!isAllowedAudioContentType(effectiveType)) {
        console.warn(`Audio content-type validation failed: ${fullS3Key} has type ${effectiveType}`);
        return res.status(400).json({
          message: "File is not an audio document",
          actualType: headResponse.ContentType || "missing",
        });
      }
    } catch (s3Error: any) {
      // Handle S3 errors (file not found, access denied, etc.)
      if (s3Error.name === "NoSuchKey" || s3Error.name === "NotFound") {
        console.warn(`Audio file not found: ${fullS3Key}`);
        return res.status(404).json({ message: "Audio file not found" });
      } else if (s3Error.name === "Forbidden" || s3Error.name === "AccessDenied") {
        console.warn(`Access denied to audio file: ${fullS3Key}`);
        return res.status(403).json({ message: "Access denied to audio file" });
      } else {
        console.error(`S3 verification error for ${fullS3Key}:`, s3Error);
        return res.status(500).json({ message: "Unable to verify audio file" });
      }
    }

    // Generate signed URL only after all security checks pass
    const signedUrl = await getS3AudioSignedUrl(fullS3Key);

    return res.status(200).json({
      signedUrl,
      contentType: "audio",
      expiresIn: 4 * 60 * 60, // 4 hours
    });
  } catch (error) {
    console.error("Error generating audio signed URL:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
}

// Use JWT-only auth since audio should be accessible to authenticated users
// but doesn't require the siteAuth cookie
export default handler;
