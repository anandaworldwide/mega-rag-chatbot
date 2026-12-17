import jwt from "jsonwebtoken";
import { emailFromAuthCookieHeader } from "@/utils/server/libraryAccessAuth";
import {
  ACCESS_EMAIL_ENV,
  applyLibraryAccessGate,
  applyLibraryAccessRequestOverrides,
  applyVisibleLibraries,
  canAccessLibrary,
  emailAllowlistFromEnv,
  encodeLibraryAccessValue,
  libraryAccessCookieNames,
  libraryAccessHeaderNames,
  overwriteCookieValue,
} from "@/utils/server/libraryAccess";
import { TEST_ACCESS_EMAIL_ENV } from "./testAccessEmailEnv";

const wikiLibrary = { name: "Ananda Family Wiki" };
const restrictedLibrary = { name: "Private Notes", accessEmailsEnv: "TEST_LIBRARY_EMAILS" };
const unmappedLibrary = { name: "Staff Drafts", accessEmailsEnv: "PRIVATE_LIBRARY_EMAILS" };
const publicLibrary = "Ananda Library";

const siteConfig = {
  includedLibraries: [publicLibrary, wikiLibrary],
};

const restrictedSiteConfig = {
  includedLibraries: [publicLibrary, wikiLibrary, restrictedLibrary],
};

describe("library access gate", () => {
  const originalTestEmails = process.env.TEST_LIBRARY_EMAILS;
  const originalPrivateEmails = process.env.PRIVATE_LIBRARY_EMAILS;
  const originalSecret = process.env.SECURE_TOKEN;

  afterEach(() => {
    if (originalTestEmails === undefined) {
      delete process.env.TEST_LIBRARY_EMAILS;
    } else {
      process.env.TEST_LIBRARY_EMAILS = originalTestEmails;
    }
    if (originalPrivateEmails === undefined) {
      delete process.env.PRIVATE_LIBRARY_EMAILS;
    } else {
      process.env.PRIVATE_LIBRARY_EMAILS = originalPrivateEmails;
    }
    if (originalSecret === undefined) {
      delete process.env.SECURE_TOKEN;
    } else {
      process.env.SECURE_TOKEN = originalSecret;
    }
  });

  test("a signed-in user who is not on any email list can see the wiki library", () => {
    delete process.env.TEST_LIBRARY_EMAILS;
    expect(canAccessLibrary(wikiLibrary, "visitor@ananda.org")).toBe(true);
    const result = applyLibraryAccessGate(siteConfig, "visitor@ananda.org", ["Ananda Library", "Ananda Family Wiki"]);
    expect(result.siteConfig.includedLibraries).toEqual([publicLibrary, wikiLibrary]);
    expect(result.selectedLibraries).toEqual(["Ananda Library", "Ananda Family Wiki"]);
  });

  test("a library that uses accessEmailsEnv stays limited to its listed emails", () => {
    process.env.TEST_LIBRARY_EMAILS = "listed@ananda.org";
    expect(canAccessLibrary(restrictedLibrary, "listed@ananda.org", TEST_ACCESS_EMAIL_ENV)).toBe(true);
    expect(canAccessLibrary(restrictedLibrary, "visitor@ananda.org", TEST_ACCESS_EMAIL_ENV)).toBe(false);

    const listed = applyLibraryAccessGate(
      restrictedSiteConfig,
      "listed@ananda.org",
      ["Ananda Library", "Ananda Family Wiki", "Private Notes"],
      TEST_ACCESS_EMAIL_ENV
    );
    expect(listed.siteConfig.includedLibraries).toEqual([publicLibrary, wikiLibrary, restrictedLibrary]);
    expect(listed.selectedLibraries).toEqual(["Ananda Library", "Ananda Family Wiki", "Private Notes"]);

    const visitor = applyLibraryAccessGate(
      restrictedSiteConfig,
      "visitor@ananda.org",
      ["Ananda Library", "Ananda Family Wiki", "Private Notes"],
      TEST_ACCESS_EMAIL_ENV
    );
    expect(visitor.siteConfig.includedLibraries).toEqual([publicLibrary, wikiLibrary]);
    expect(visitor.selectedLibraries).toEqual(["Ananda Library", "Ananda Family Wiki"]);
  });

  test("an allowed user who omits the wiki from selectedLibraries keeps it out of search", () => {
    const result = applyLibraryAccessGate(siteConfig, "visitor@ananda.org", ["Ananda Library"]);
    expect(result.siteConfig.includedLibraries).toEqual([publicLibrary, wikiLibrary]);
    expect(result.selectedLibraries).toEqual(["Ananda Library"]);
  });

  test("a request for only a restricted library falls back to the other libraries", () => {
    delete process.env.TEST_LIBRARY_EMAILS;
    const result = applyLibraryAccessGate(
      restrictedSiteConfig,
      "me@ananda.org",
      ["Private Notes"],
      TEST_ACCESS_EMAIL_ENV
    );
    expect(result.siteConfig).toEqual(applyVisibleLibraries(restrictedSiteConfig, []));
    expect(result.selectedLibraries).toBeUndefined();
  });

  test("a library without accessEmailsEnv stays open to every user", () => {
    delete process.env.TEST_LIBRARY_EMAILS;
    const openConfig = { includedLibraries: [publicLibrary, { name: "Crystal Clarity" }] };
    const result = applyLibraryAccessGate(openConfig, undefined, ["Ananda Library", "Crystal Clarity"]);
    expect(result.siteConfig).toEqual(openConfig);
    expect(result.selectedLibraries).toEqual(["Ananda Library", "Crystal Clarity"]);
    expect(canAccessLibrary(publicLibrary, undefined)).toBe(true);
    expect(canAccessLibrary(wikiLibrary, undefined)).toBe(true);
  });

  test("TEST_LIBRARY_EMAILS is absent from the production map and stays fail-closed", () => {
    process.env.TEST_LIBRARY_EMAILS = "mapped@ananda.org";
    expect(Object.prototype.hasOwnProperty.call(ACCESS_EMAIL_ENV, "TEST_LIBRARY_EMAILS")).toBe(false);
    expect(emailAllowlistFromEnv("TEST_LIBRARY_EMAILS").size).toBe(0);
    expect(canAccessLibrary(restrictedLibrary, "mapped@ananda.org")).toBe(false);
  });

  test("an accessEmailsEnv name in an injected map resolves", () => {
    process.env.TEST_LIBRARY_EMAILS = "mapped@ananda.org";
    expect(canAccessLibrary(restrictedLibrary, "mapped@ananda.org", TEST_ACCESS_EMAIL_ENV)).toBe(true);
    expect(emailAllowlistFromEnv("TEST_LIBRARY_EMAILS", TEST_ACCESS_EMAIL_ENV).has("mapped@ananda.org")).toBe(true);
  });

  test("an accessEmailsEnv name that is not in the static map yields no access", () => {
    process.env.TEST_LIBRARY_EMAILS = "mapped@ananda.org";
    process.env.PRIVATE_LIBRARY_EMAILS = "mapped@ananda.org";
    expect(canAccessLibrary(unmappedLibrary, "mapped@ananda.org", TEST_ACCESS_EMAIL_ENV)).toBe(false);
    expect(emailAllowlistFromEnv("PRIVATE_LIBRARY_EMAILS", TEST_ACCESS_EMAIL_ENV).size).toBe(0);
    const result = applyLibraryAccessGate(
      { includedLibraries: [publicLibrary, wikiLibrary, unmappedLibrary] },
      "mapped@ananda.org",
      ["Ananda Library", "Ananda Family Wiki", "Staff Drafts"],
      TEST_ACCESS_EMAIL_ENV
    );
    expect(
      result.siteConfig.includedLibraries?.map((entry) => (typeof entry === "string" ? entry : entry.name))
    ).toEqual(["Ananda Library", "Ananda Family Wiki"]);
    expect(result.selectedLibraries).toEqual(["Ananda Library", "Ananda Family Wiki"]);
  });

  test("two restricted libraries are handled independently", () => {
    process.env.TEST_LIBRARY_EMAILS = "notes@ananda.org";
    process.env.PRIVATE_LIBRARY_EMAILS = "private@ananda.org, notes@ananda.org";
    const twoRestricted = {
      includedLibraries: [publicLibrary, wikiLibrary, restrictedLibrary, unmappedLibrary],
    };

    const notesOnly = applyLibraryAccessGate(
      twoRestricted,
      "notes@ananda.org",
      ["Ananda Library", "Ananda Family Wiki", "Private Notes", "Staff Drafts"],
      TEST_ACCESS_EMAIL_ENV
    );
    expect(
      notesOnly.siteConfig.includedLibraries?.map((entry) => (typeof entry === "string" ? entry : entry.name))
    ).toEqual(["Ananda Library", "Ananda Family Wiki", "Private Notes"]);
    expect(notesOnly.selectedLibraries).toEqual(["Ananda Library", "Ananda Family Wiki", "Private Notes"]);

    const privateOnly = applyLibraryAccessGate(
      twoRestricted,
      "private@ananda.org",
      ["Ananda Library", "Ananda Family Wiki", "Private Notes", "Staff Drafts"],
      TEST_ACCESS_EMAIL_ENV
    );
    expect(
      privateOnly.siteConfig.includedLibraries?.map((entry) => (typeof entry === "string" ? entry : entry.name))
    ).toEqual(["Ananda Library", "Ananda Family Wiki"]);
    expect(privateOnly.selectedLibraries).toEqual(["Ananda Library", "Ananda Family Wiki"]);
  });

  test("the selector cookie is not enough by itself", () => {
    delete process.env.TEST_LIBRARY_EMAILS;
    expect(libraryAccessCookieNames(`libraryAccess=${encodeLibraryAccessValue(["Private Notes"])}`)).toEqual([
      "Private Notes",
    ]);
    expect(canAccessLibrary(restrictedLibrary, "me@ananda.org", TEST_ACCESS_EMAIL_ENV)).toBe(false);
  });

  test("a valid auth cookie yields the email and a forged token does not", () => {
    process.env.SECURE_TOKEN = "library-access-test-secret";
    const token = jwt.sign({ client: "web", email: "me@ananda.org" }, process.env.SECURE_TOKEN, {
      algorithm: "HS256",
      issuer: "mega-rag-chatbot",
      audience: "mega-rag-chatbot-users",
    });
    expect(emailFromAuthCookieHeader(`authToken=${token}`)).toBe("me@ananda.org");
    expect(emailFromAuthCookieHeader("authToken=not-a-jwt")).toBeUndefined();
    expect(emailFromAuthCookieHeader(`authToken=parent-junk; authToken=${token}`)).toBe("me@ananda.org");
  });

  test("prefers the host authToken when a parent-domain token is also valid", () => {
    process.env.SECURE_TOKEN = "library-access-test-secret";
    const parentToken = jwt.sign({ client: "web", email: "parent@ananda.org" }, process.env.SECURE_TOKEN, {
      algorithm: "HS256",
      issuer: "mega-rag-chatbot",
      audience: "mega-rag-chatbot-users",
    });
    const hostToken = jwt.sign({ client: "web", email: "host@ananda.org" }, process.env.SECURE_TOKEN, {
      algorithm: "HS256",
      issuer: "mega-rag-chatbot",
      audience: "mega-rag-chatbot-users",
    });
    expect(emailFromAuthCookieHeader(`authToken=${parentToken}; authToken=${hostToken}`)).toBe("host@ananda.org");
  });

  test("chat API applyLibraryAccessGate keeps the wiki for a user who is not on any list", () => {
    process.env.TEST_LIBRARY_EMAILS = "allowed@ananda.org";
    const result = applyLibraryAccessGate(siteConfig, "visitor@ananda.org", ["Ananda Family Wiki"]);
    expect(result.siteConfig.includedLibraries).toEqual([publicLibrary, wikiLibrary]);
    expect(result.selectedLibraries).toEqual(["Ananda Family Wiki"]);
  });

  test("chat API applyLibraryAccessGate blocks a restricted library for a user who is not on the list", () => {
    process.env.TEST_LIBRARY_EMAILS = "allowed@ananda.org";
    const result = applyLibraryAccessGate(
      restrictedSiteConfig,
      "visitor@ananda.org",
      ["Private Notes"],
      TEST_ACCESS_EMAIL_ENV
    );
    expect(result.siteConfig.includedLibraries).toEqual([publicLibrary, wikiLibrary]);
    expect(result.selectedLibraries).toBeUndefined();
  });

  test("crystal and ananda-public library lists do not change when restricted libraries are stripped", () => {
    const crystal = { includedLibraries: ["Crystal Clarity"] };
    const anandaPublic = {
      includedLibraries: [
        { name: "ananda.org", weight: 67 },
        { name: "Crystal Clarity", weight: 33 },
      ],
    };
    expect(applyVisibleLibraries(crystal, [])).toEqual(crystal);
    expect(applyVisibleLibraries(anandaPublic, [])).toEqual(anandaPublic);
  });

  test("the server header reader hides restricted libraries when the header is missing or unknown", () => {
    expect(libraryAccessHeaderNames(encodeLibraryAccessValue(["Ananda Family Wiki"]))).toEqual(["Ananda Family Wiki"]);
    expect(libraryAccessHeaderNames("")).toEqual([]);
    expect(libraryAccessHeaderNames(undefined)).toEqual([]);
    expect(libraryAccessHeaderNames("true")).toEqual(["true"]);
    expect(libraryAccessHeaderNames([encodeLibraryAccessValue(["Ananda Family Wiki"]), "other"])).toEqual([
      "Ananda Family Wiki",
    ]);
  });

  test("request overrides delete a spoofed access header and cookie", () => {
    const headers = new Headers({
      "x-library-access": encodeLibraryAccessValue(["Ananda Family Wiki"]),
      cookie: "authToken=abc; libraryAccess=Ananda%20Family%20Wiki; other=keep",
    });
    applyLibraryAccessRequestOverrides(headers, []);
    expect(headers.get("x-library-access")).toBe("");
    expect(headers.get("cookie")).toBe("authToken=abc; other=keep; libraryAccess=");
    expect(overwriteCookieValue("libraryAccess=old; uuid=x", "libraryAccess", "")).toBe("uuid=x; libraryAccess=");
  });

  test("request overrides drop reconstructed cookie attributes and keep uuid", () => {
    const headers = new Headers({
      cookie: "uuid=abc--sig; Path=/; SameSite=Lax; libraryAccess=old; Path=/; HttpOnly",
    });
    applyLibraryAccessRequestOverrides(headers, []);
    expect(headers.get("cookie")).toBe("uuid=abc--sig; libraryAccess=");
    expect(overwriteCookieValue("uuid=abc--sig; Path=/; libraryAccess=old", "libraryAccess", "new")).toBe(
      "uuid=abc--sig; libraryAccess=new"
    );
  });

  test("request overrides keep authToken on a login-site cookie header with attributes", () => {
    const headers = new Headers({
      cookie: "authToken=jwt-value; Path=/; HttpOnly; hasSession=1; Path=/; uuid=abc--sig; Path=/; libraryAccess=old",
    });
    applyLibraryAccessRequestOverrides(headers, []);
    expect(headers.get("cookie")).toBe("authToken=jwt-value; hasSession=1; uuid=abc--sig; libraryAccess=");
  });
});
