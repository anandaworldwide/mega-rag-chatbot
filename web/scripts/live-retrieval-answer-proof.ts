/**
 * Live proof for the fetch-additional-sources answer guard.
 *
 * Calls setupAndExecuteLanguageModelChain with the production model path
 * (site-config modelName) and real Pinecone retrieval.
 * Does not start Next and does not call Vercel.
 *
 * Usage (from web/):
 *   npx tsx scripts/live-retrieval-answer-proof.ts
 */
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OpenAIEmbeddings } from "@langchain/openai";
import { PineconeStore } from "@langchain/pinecone";
import type { Index, RecordMetadata } from "@pinecone-database/pinecone";
import { isGrokModel } from "../src/utils/server/llmModelIds";
import { loadSiteConfigSync } from "../src/utils/server/loadSiteConfig";
import { getCachedPineconeIndex } from "../src/utils/server/pinecone-client";
import { getPineconeIndexName } from "../src/utils/server/pinecone-config";
import { setupAndExecuteLanguageModelChain } from "../src/utils/server/makechain";
import { determineActiveMediaTypes } from "../src/utils/determineActiveMediaTypes";
import { buildPineconeAccessFilterClauses } from "../src/utils/server/accessLevelUtils";
import {
  isIncompleteRetrievalAnswer,
  RETRIEVAL_FETCH_FAILED_USER_MESSAGE,
  RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE,
  RETRIEVAL_ROUND_LIMIT_USER_MESSAGE,
} from "../src/utils/server/tools/retrievalTools";
import type { StreamingResponseData } from "../src/types/StreamingResponseData";

const REQUIRED_ENV = [
  "XAI_API_KEY",
  "OPENAI_API_KEY",
  "PINECONE_API_KEY",
  "PINECONE_INDEX_NAME",
  "SITE_ID",
  "OPENAI_EMBEDDINGS_MODEL",
] as const;

type ProofEvent = {
  kind: "status" | "token" | "sources" | "done" | "error" | "other";
  preview: string;
};

type ProofRow = {
  id: string;
  question: string;
  pass: boolean;
  failReason: string | null;
  model: string;
  fetchedMore: boolean;
  completeList: boolean;
  retrievalRounds: number;
  sourceCount: number;
  listedCount: number | null;
  last300: string;
  eventCount: number;
};

const CHAPTERS_QUESTION = "List all the chapters of Autobiography of a Yogi";
const CHAKRAS_QUESTION = "List all the chakras";
const JAIRAM_QUESTION = "Who is Jairam?";
const KRIYA_QUESTION = "What is Kriya Yoga?";
const JAIRAM_LIBRARIES = ["Ananda Library", "Ananda Family Wiki"];
/** Known Grok id for xAI key preflight when the site model is not Grok. */
const XAI_PREFLIGHT_FALLBACK_MODEL = "grok-4.5";

const CHAKRA_ALIASES: Record<string, string> = {
  muladhara: "root",
  root: "root",
  svadhisthana: "sacral",
  sacral: "sacral",
  manipura: "solar plexus",
  "solar plexus": "solar plexus",
  anahata: "heart",
  heart: "heart",
  vishuddha: "throat",
  vishudda: "throat",
  throat: "throat",
  ajna: "third eye",
  "ajña": "third eye",
  "third eye": "third eye",
  sahasrara: "crown",
  crown: "crown",
};

function countListedChapters(text: string): number {
  const numbered = new Set<number>();
  const patterns = [/(?:^|\n)\s*(?:chapter\s+)?(\d{1,2})[\.:\)]\s+\S/gi, /chapter\s+(\d{1,2})\b/gi];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const n = Number.parseInt(match[1], 10);
      if (n >= 1 && n <= 60) {
        numbered.add(n);
      }
    }
  }
  return numbered.size;
}

function countListedChakras(text: string): number {
  const lower = text.toLowerCase();
  const found = new Set<string>();
  for (const [name, key] of Object.entries(CHAKRA_ALIASES)) {
    if (lower.includes(name)) {
      found.add(key);
    }
  }
  return found.size;
}

function envPresence(): { missing: string[]; present: string[] } {
  const missing: string[] = [];
  const present: string[] = [];
  for (const key of REQUIRED_ENV) {
    if (process.env[key] && String(process.env[key]).trim()) {
      present.push(key);
    } else {
      missing.push(key);
    }
  }
  return { missing, present };
}

function isClearFailureNote(text: string): boolean {
  return (
    text === RETRIEVAL_FETCH_FAILED_USER_MESSAGE ||
    text === RETRIEVAL_ROUND_LIMIT_USER_MESSAGE ||
    text === RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE
  );
}

function eventPreview(data: StreamingResponseData): ProofEvent {
  if (data.status) {
    return { kind: "status", preview: String(data.status) };
  }
  if (data.token) {
    const token = data.token;
    return { kind: "token", preview: token.length > 80 ? `${token.slice(0, 80)}…` : token };
  }
  if (data.sourceDocs) {
    return { kind: "sources", preview: `sourceDocs=${data.sourceDocs.length}` };
  }
  if (data.done) {
    return { kind: "done", preview: "done" };
  }
  if (data.error) {
    return { kind: "error", preview: String(data.error) };
  }
  return { kind: "other", preview: Object.keys(data).join(",") };
}

async function runOneQuestion(
  question: string,
  siteConfig: NonNullable<ReturnType<typeof loadSiteConfigSync>>,
  options?: { selectedLibraries?: string[] }
): Promise<{ row: Omit<ProofRow, "id">; events: ProofEvent[]; rawTail: StreamingResponseData[] }> {
  const indexName = getPineconeIndexName() || "";
  const index = (await getCachedPineconeIndex(indexName)) as Index<RecordMetadata>;
  const activeTypes = determineActiveMediaTypes({ text: true }, siteConfig.enabledMediaTypes);
  const filter = {
    $and: [{ type: { $in: activeTypes } }, ...buildPineconeAccessFilterClauses(200, siteConfig)],
  };
  const vectorStore = await PineconeStore.fromExistingIndex(
    new OpenAIEmbeddings({
      model: process.env.OPENAI_EMBEDDINGS_MODEL,
    }),
    { pineconeIndex: index, textKey: "text" }
  );
  const retriever = vectorStore.asRetriever({
    k: 4,
    filter,
  });

  const events: ProofEvent[] = [];
  const rawEvents: StreamingResponseData[] = [];
  let streamed = "";
  let fetchedMore = false;
  let statusRounds = 0;
  const timingMetrics: { toolRounds?: number; completeListRequested?: boolean } = {
    toolRounds: 0,
    completeListRequested: false,
  };

  const sendData = (data: StreamingResponseData) => {
    rawEvents.push(data);
    events.push(eventPreview(data));
    if (data.status === "retrieving_more_sources") {
      fetchedMore = true;
      statusRounds += 1;
      streamed = "";
    }
    if (data.token) {
      streamed += data.token;
    }
  };

  const result = await setupAndExecuteLanguageModelChain(
    retriever,
    question,
    [],
    sendData,
    4,
    filter,
    siteConfig,
    Date.now(),
    true,
    undefined,
    timingMetrics,
    siteConfig.modelName,
    options?.selectedLibraries,
    "whole_library",
    undefined,
    200,
    "live-retrieval-proof"
  );

  const answer = (result.fullResponse || streamed).trim();
  const last300 = answer.slice(-300);
  const endsOnFetchingMore = isIncompleteRetrievalAnswer(answer) && !isClearFailureNote(answer);
  const completeList = timingMetrics.completeListRequested === true;
  const retrievalRounds = Number(timingMetrics.toolRounds) || statusRounds;
  const sourceCount = Array.isArray(result.finalDocs) ? result.finalDocs.length : 0;
  const listedCount =
    question === CHAPTERS_QUESTION
      ? countListedChapters(answer)
      : question === CHAKRAS_QUESTION
        ? countListedChakras(answer)
        : null;
  const expectsNoExtraSearch = question === JAIRAM_QUESTION || question === KRIYA_QUESTION;
  const unexpectedCompleteList = expectsNoExtraSearch && completeList;
  const unexpectedExtraSearch = expectsNoExtraSearch && retrievalRounds > 0;
  const pass = answer.length > 0 && !endsOnFetchingMore && !unexpectedCompleteList && !unexpectedExtraSearch;
  const failReason = !answer
    ? "empty answer"
    : endsOnFetchingMore
      ? "ended on interim fetching-more narration"
      : unexpectedCompleteList
        ? "normal question set complete_list"
        : unexpectedExtraSearch
          ? "normal question used extra retrieval"
          : null;

  return {
    row: {
      question,
      pass,
      failReason,
      model: result.model || siteConfig.modelName || "unknown",
      fetchedMore,
      completeList,
      retrievalRounds,
      sourceCount,
      listedCount,
      last300,
      eventCount: events.length,
    },
    events,
    rawTail: rawEvents.slice(-8),
  };
}

function xaiPreflightModel(answerModel: string): string {
  return isGrokModel(answerModel) ? answerModel : XAI_PREFLIGHT_FALLBACK_MODEL;
}

async function preflightExternalKeys(answerModel: string): Promise<string[]> {
  const rejected: string[] = [];
  const xaiKey = process.env.XAI_API_KEY || "";
  const xaiModel = xaiPreflightModel(answerModel);
  try {
    const xaiResponse = await fetch("https://api.x.ai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${xaiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: xaiModel,
        messages: [{ role: "user", content: "Reply with the single word ok." }],
        max_tokens: 8,
      }),
    });
    if (!xaiResponse.ok) {
      rejected.push("XAI_API_KEY");
    }
  } catch {
    rejected.push("XAI_API_KEY");
  }

  const pineconeKey = process.env.PINECONE_API_KEY || "";
  try {
    const pineconeResponse = await fetch("https://api.pinecone.io/indexes", {
      headers: {
        "Api-Key": pineconeKey,
        "X-Pinecone-API-Version": "2025-04",
      },
    });
    if (!pineconeResponse.ok) {
      rejected.push("PINECONE_API_KEY");
    }
  } catch {
    rejected.push("PINECONE_API_KEY");
  }

  return rejected;
}

async function main() {
  process.env.PINECONE_INDEX_NAME = "ananda-2026-09-26--3-large";
  process.env.OPENAI_EMBEDDINGS_MODEL = "text-embedding-3-large";
  process.env.SITE_ID = "ananda";

  const presence = envPresence();
  if (presence.missing.length > 0) {
    console.error(
      `Live proof skipped. Missing env vars: ${presence.missing.join(", ")}. Present: ${presence.present.join(", ")}.`
    );
    process.exit(2);
  }

  const siteConfig = loadSiteConfigSync();
  if (!siteConfig) {
    console.error("Live proof skipped. loadSiteConfigSync returned null.");
    process.exit(2);
  }
  const answerModel = siteConfig.modelName || "unknown";

  const rejectedKeys = await preflightExternalKeys(answerModel);
  if (rejectedKeys.length > 0) {
    const artifactDir = "/opt/cursor/artifacts";
    await mkdir(artifactDir, { recursive: true });
    const blocked = {
      generatedAt: new Date().toISOString(),
      siteId: process.env.SITE_ID,
      modelName: answerModel,
      presentEnv: presence.present,
      rejectedEnv: rejectedKeys,
      summary: {
        passed: 0,
        failed: 10,
        blocked: true,
        reason:
          `Required env var names are present, but the live providers rejected the keys. Real ${answerModel} retrieval runs cannot start.`,
      },
      rows: [
        ...Array.from({ length: 3 }, (_, index) => ({
          id: `chapters-${index + 1}`,
          question: CHAPTERS_QUESTION,
          pass: false,
          failReason: `blocked: rejected ${rejectedKeys.join(", ")}`,
          model: answerModel,
          fetchedMore: false,
          completeList: false,
          retrievalRounds: 0,
          sourceCount: 0,
          listedCount: null,
          last300: "",
          eventCount: 0,
        })),
        ...Array.from({ length: 3 }, (_, index) => ({
          id: `chakras-${index + 1}`,
          question: CHAKRAS_QUESTION,
          pass: false,
          failReason: `blocked: rejected ${rejectedKeys.join(", ")}`,
          model: answerModel,
          fetchedMore: false,
          completeList: false,
          retrievalRounds: 0,
          sourceCount: 0,
          listedCount: null,
          last300: "",
          eventCount: 0,
        })),
        ...Array.from({ length: 2 }, (_, index) => ({
          id: `jairam-${index + 1}`,
          question: JAIRAM_QUESTION,
          pass: false,
          failReason: `blocked: rejected ${rejectedKeys.join(", ")}`,
          model: answerModel,
          fetchedMore: false,
          completeList: false,
          retrievalRounds: 0,
          sourceCount: 0,
          listedCount: null,
          last300: "",
          eventCount: 0,
        })),
        ...Array.from({ length: 2 }, (_, index) => ({
          id: `kriya-${index + 1}`,
          question: KRIYA_QUESTION,
          pass: false,
          failReason: `blocked: rejected ${rejectedKeys.join(", ")}`,
          model: answerModel,
          fetchedMore: false,
          completeList: false,
          retrievalRounds: 0,
          sourceCount: 0,
          listedCount: null,
          last300: "",
          eventCount: 0,
        })),
      ],
    };
    await writeFile(
      path.join(artifactDir, "live-retrieval-answer-proof.json"),
      JSON.stringify(blocked, null, 2),
      "utf8"
    );
    const table = [
      "| id | result | complete_list | retrieval rounds | sources | listed |",
      "| --- | --- | --- | --- | --- | --- |",
      ...blocked.rows.map(
        (row) => `| ${row.id} | BLOCKED (${row.failReason}) | false | 0 | 0 | |`
      ),
    ].join("\n");
    await writeFile(
      path.join(artifactDir, "live-retrieval-answer-proof.md"),
      `# Live retrieval answer proof\n\nBlocked. Present env names: ${presence.present.join(", ")}.\nRejected keys: ${rejectedKeys.join(", ")}.\n\n${table}\n`,
      "utf8"
    );
    console.error(
      `Live proof blocked. Present env names: ${presence.present.join(", ")}. Rejected by provider: ${rejectedKeys.join(", ")}.`
    );
    process.exit(2);
  }

  const questions: Array<{ id: string; question: string; selectedLibraries?: string[] }> = [
    { id: "chapters-1", question: CHAPTERS_QUESTION },
    { id: "chapters-2", question: CHAPTERS_QUESTION },
    { id: "chapters-3", question: CHAPTERS_QUESTION },
    { id: "chakras-1", question: CHAKRAS_QUESTION },
    { id: "chakras-2", question: CHAKRAS_QUESTION },
    { id: "chakras-3", question: CHAKRAS_QUESTION },
    { id: "jairam-1", question: JAIRAM_QUESTION, selectedLibraries: JAIRAM_LIBRARIES },
    { id: "jairam-2", question: JAIRAM_QUESTION, selectedLibraries: JAIRAM_LIBRARIES },
    { id: "kriya-1", question: KRIYA_QUESTION },
    { id: "kriya-2", question: KRIYA_QUESTION },
  ];

  const rows: ProofRow[] = [];
  let sampleRawTail: StreamingResponseData[] = [];
  let sampleEvents: ProofEvent[] = [];
  let sampleId = "";

  for (const item of questions) {
    console.log(`Running ${item.id}...`);
    try {
      const { row, events, rawTail } = await runOneQuestion(item.question, siteConfig, {
        selectedLibraries: item.selectedLibraries,
      });
      rows.push({ id: item.id, ...row });
      if (!sampleId) {
        sampleId = item.id;
        sampleEvents = events;
        sampleRawTail = rawTail;
      }
      console.log(
        `${item.id}: ${row.pass ? "PASS" : "FAIL"} model=${row.model} complete_list=${row.completeList} rounds=${row.retrievalRounds} sources=${row.sourceCount} listed=${row.listedCount ?? "-"}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown error";
      rows.push({
        id: item.id,
        question: item.question,
        pass: false,
        failReason: `handler error: ${message}`,
        model: siteConfig.modelName || "unknown",
        fetchedMore: false,
        completeList: false,
        retrievalRounds: 0,
        sourceCount: 0,
        listedCount: null,
        last300: "",
        eventCount: 0,
      });
      console.log(`${item.id}: FAIL handler error`);
    }
  }

  const artifactDir = "/opt/cursor/artifacts";
  await mkdir(artifactDir, { recursive: true });
  const artifact = {
    generatedAt: new Date().toISOString(),
    siteId: process.env.SITE_ID,
    modelName: siteConfig.modelName,
    presentEnv: presence.present,
    summary: {
      passed: rows.filter((row) => row.pass).length,
      failed: rows.filter((row) => !row.pass).length,
    },
    rows,
    sampleStream: {
      id: sampleId,
      events: sampleEvents,
      rawTail: sampleRawTail.map((event) => {
        const copy: Record<string, unknown> = { ...event };
        if (Array.isArray(event.sourceDocs)) {
          copy.sourceDocs = `[${event.sourceDocs.length} docs omitted]`;
        }
        return copy;
      }),
    },
  };

  const artifactPath = path.join(artifactDir, "live-retrieval-answer-proof.json");
  await writeFile(artifactPath, JSON.stringify(artifact, null, 2), "utf8");

  const tableLines = [
    "| id | result | complete_list | retrieval rounds | sources | listed | last 300 chars |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map((row) => {
      const last = row.last300.replace(/\|/g, "\\|").replace(/\n/g, " ");
      return `| ${row.id} | ${row.pass ? "PASS" : `FAIL (${row.failReason})`} | ${row.completeList} | ${row.retrievalRounds} | ${row.sourceCount} | ${row.listedCount ?? "-"} | ${last} |`;
    }),
  ];
  const mdPath = path.join(artifactDir, "live-retrieval-answer-proof.md");
  await writeFile(
    mdPath,
    `# Live retrieval answer proof\n\nModel: ${siteConfig.modelName}\n\n${tableLines.join("\n")}\n`,
    "utf8"
  );

  console.log(`Wrote ${artifactPath}`);
  console.log(`Wrote ${mdPath}`);
  if (rows.some((row) => !row.pass)) {
    process.exit(1);
  }
}

const isDirect = process.argv[1] === fileURLToPath(import.meta.url);
if (isDirect) {
  main().catch((error) => {
    console.error("Live proof failed to start.");
    console.error(error instanceof Error ? error.message : "unknown error");
    process.exit(1);
  });
}
