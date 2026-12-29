/**
 * @jest-environment node
 */

import fs from "fs";
import path from "path";

type FirestoreIndex = {
  collectionGroup: string;
  queryScope: string;
  fields: Array<{ fieldPath: string; order: string }>;
};

type FirestoreIndexFile = {
  indexes: FirestoreIndex[];
};

const REPO_ROOT = path.resolve(__dirname, "../..");

function readIndexFile(fileName: string): FirestoreIndexFile {
  const filePath = path.join(REPO_ROOT, fileName);
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as FirestoreIndexFile;
}

function hasShareTurnsIndex(parsed: FirestoreIndexFile, collectionGroup: string): boolean {
  return parsed.indexes.some(
    (index) =>
      index.collectionGroup === collectionGroup &&
      index.queryScope === "COLLECTION" &&
      index.fields.length === 2 &&
      index.fields[0].fieldPath === "convId" &&
      index.fields[0].order === "ASCENDING" &&
      index.fields[1].fieldPath === "timestamp" &&
      index.fields[1].order === "DESCENDING"
  );
}

describe("Firestore index files for the share API", () => {
  it("records convId ASCENDING and timestamp DESCENDING on prod_chatLogs", () => {
    const parsed = readIndexFile("firestore.indexes.prod.json");
    expect(hasShareTurnsIndex(parsed, "prod_chatLogs")).toBe(true);
  });

  it("records convId ASCENDING and timestamp DESCENDING on dev_chatLogs", () => {
    const parsed = readIndexFile("firestore.indexes.dev.json");
    expect(hasShareTurnsIndex(parsed, "dev_chatLogs")).toBe(true);
  });
});
