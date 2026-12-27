/** @jest-environment node */

const mockCreate = jest.fn();

jest.mock("openai", () => ({
  OpenAI: jest.fn().mockImplementation(() => ({
    chat: {
      completions: {
        create: (...args: unknown[]) => mockCreate(...args),
      },
    },
  })),
}));

import { OpenAI } from "openai";
import {
  classifyGeographicLocation,
  GEOGRAPHIC_LOCATION_CHECK_MODEL,
  GEOGRAPHIC_LOCATION_CHECK_PROMPT,
  isGeographicLocationCheckEnabled,
  parseGeographicLocationCheckOutput,
  runLocationCheckWithRetrieval,
} from "@/utils/server/geographicLocationCheck";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("geographicLocationCheck", () => {
  describe("model and prompt", () => {
    it("uses gpt-6-luna as the fast check model", () => {
      expect(GEOGRAPHIC_LOCATION_CHECK_MODEL).toBe("gpt-6-luna");
    });

    it("keeps the prompt to a location-only flag", () => {
      expect(GEOGRAPHIC_LOCATION_CHECK_PROMPT).toContain('"location": boolean');
      expect(GEOGRAPHIC_LOCATION_CHECK_PROMPT).not.toContain("expand_sources");
      expect(GEOGRAPHIC_LOCATION_CHECK_PROMPT).not.toContain("technique_request");
      expect(GEOGRAPHIC_LOCATION_CHECK_PROMPT).not.toContain("list_request");
    });
  });

  describe("isGeographicLocationCheckEnabled", () => {
    const originalEnv = process.env.ENABLE_GEOGRAPHIC_LOCATION_CHECK;

    afterEach(() => {
      if (originalEnv === undefined) {
        delete process.env.ENABLE_GEOGRAPHIC_LOCATION_CHECK;
      } else {
        process.env.ENABLE_GEOGRAPHIC_LOCATION_CHECK = originalEnv;
      }
    });

    it("is off when site config omits the flag", () => {
      expect(isGeographicLocationCheckEnabled(undefined)).toBe(false);
      expect(isGeographicLocationCheckEnabled({})).toBe(false);
      expect(isGeographicLocationCheckEnabled({ enableGeographicLocationCheck: false })).toBe(false);
    });

    it("is on only from site config", () => {
      expect(isGeographicLocationCheckEnabled({ enableGeographicLocationCheck: true })).toBe(true);
    });

    it("does not turn on from an environment variable", () => {
      process.env.ENABLE_GEOGRAPHIC_LOCATION_CHECK = "true";
      expect(isGeographicLocationCheckEnabled({})).toBe(false);
    });
  });

  describe("parseGeographicLocationCheckOutput", () => {
    it("reads a structured location true flag", () => {
      expect(parseGeographicLocationCheckOutput('{"location": true}')).toBe(true);
    });

    it("reads a structured location false flag", () => {
      expect(parseGeographicLocationCheckOutput('{"location": false}')).toBe(false);
    });

    it("reads JSON inside a fenced block", () => {
      expect(parseGeographicLocationCheckOutput('```json\n{"location": true}\n```')).toBe(true);
    });

    it("rejects English prefixes instead of a boolean flag", () => {
      expect(parseGeographicLocationCheckOutput("LOCATION: yes")).toBeNull();
      expect(parseGeographicLocationCheckOutput("Yes, this is a location query.")).toBeNull();
      expect(parseGeographicLocationCheckOutput('{"location": "true"}')).toBeNull();
    });

    it("rejects invalid JSON", () => {
      expect(parseGeographicLocationCheckOutput("{")).toBeNull();
      expect(parseGeographicLocationCheckOutput("")).toBeNull();
    });
  });

  describe("classifyGeographicLocation", () => {
    const originalApiKey = process.env.OPENAI_API_KEY;

    beforeEach(() => {
      mockCreate.mockReset();
    });

    afterEach(() => {
      if (originalApiKey === undefined) {
        delete process.env.OPENAI_API_KEY;
      } else {
        process.env.OPENAI_API_KEY = originalApiKey;
      }
    });

    it("marks a real geographic query as location", async () => {
      const result = await classifyGeographicLocation("Where is the nearest center in Portland?", {
        invokeModel: async () => '{"location": true}',
      });
      expect(result).toEqual({ isGeographicLocation: true, status: "ok" });
    });

    it("marks a city or country presence query as location", async () => {
      const result = await classifyGeographicLocation("Are there groups in Italy?", {
        invokeModel: async () => '{"location": true}',
      });
      expect(result).toEqual({ isGeographicLocation: true, status: "ok" });
    });

    it("marks a nearby address query as location", async () => {
      const result = await classifyGeographicLocation("What is the address of the center near 94705?", {
        invokeModel: async () => '{"location": true}',
      });
      expect(result).toEqual({ isGeographicLocation: true, status: "ok" });
    });

    it("marks a metaphorical path question as not location", async () => {
      const result = await classifyGeographicLocation("How do I find the spiritual path?", {
        invokeModel: async () => '{"location": false}',
      });
      expect(result).toEqual({ isGeographicLocation: false, status: "ok" });
    });

    it("marks nearness, place, and inner-center questions as not location", async () => {
      const questions = [
        "How can I feel nearness to God?",
        "What is my place on the spiritual path?",
        "Where is the center within?",
        "What is the right direction for my life?",
        "How do I close the distance from God?",
      ];
      for (const question of questions) {
        const result = await classifyGeographicLocation(question, {
          invokeModel: async () => '{"location": false}',
        });
        expect(result).toEqual({ isGeographicLocation: false, status: "ok" });
      }
    });

    it("marks an Italian metaphorical nearness question as not location", async () => {
      const result = await classifyGeographicLocation("Come posso sentire la vicinanza di Dio?", {
        invokeModel: async () => '{"location": false}',
      });
      expect(result).toEqual({ isGeographicLocation: false, status: "ok" });
    });

    it("fails safe on an invalid model response", async () => {
      const result = await classifyGeographicLocation("Where is the nearest center?", {
        invokeModel: async () => "LOCATION: yes",
      });
      expect(result).toEqual({ isGeographicLocation: false, status: "unparseable" });
    });

    it("fails safe when the model throws", async () => {
      const result = await classifyGeographicLocation("Where is the nearest center?", {
        invokeModel: async () => {
          throw new Error("upstream");
        },
      });
      expect(result).toEqual({ isGeographicLocation: false, status: "error" });
    });

    it("fails safe when the model exceeds the wait limit", async () => {
      const result = await classifyGeographicLocation("Where is the nearest center?", {
        timeoutMs: 20,
        invokeModel: async () => {
          await delay(80);
          return '{"location": true}';
        },
      });
      expect(result).toEqual({ isGeographicLocation: false, status: "timeout" });
    });

    it("calls gpt-6-luna with no max_tokens and reasoning_effort none", async () => {
      process.env.OPENAI_API_KEY = "test-key";
      mockCreate.mockResolvedValue({
        choices: [{ message: { content: '{"location": true}' } }],
      });

      const result = await classifyGeographicLocation("Where is the nearest center?");

      expect(result).toEqual({ isGeographicLocation: true, status: "ok" });
      expect(OpenAI).toHaveBeenCalled();
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          model: "gpt-6-luna",
          temperature: 0,
          max_completion_tokens: 120,
          reasoning_effort: "none",
          response_format: { type: "json_object" },
        })
      );
      expect(mockCreate.mock.calls[0][0].max_tokens).toBeUndefined();
    });
  });

  describe("runLocationCheckWithRetrieval", () => {
    it("starts the location check before retrieval ends", async () => {
      const events: string[] = [];
      const locationCheckPromise = (async () => {
        events.push("check-start");
        await delay(40);
        events.push("check-end");
        return { isGeographicLocation: true, status: "ok" as const };
      })();
      events.push("check-launched");

      const { location, retrieved } = await runLocationCheckWithRetrieval(locationCheckPromise, async () => {
        events.push("retrieve-start");
        await delay(40);
        events.push("retrieve-end");
        return ["doc"];
      });

      expect(location.isGeographicLocation).toBe(true);
      expect(retrieved).toEqual(["doc"]);
      expect(events.indexOf("check-start")).toBeLessThan(events.indexOf("retrieve-end"));
      expect(events.indexOf("retrieve-start")).toBeLessThan(events.indexOf("check-end"));
      expect(events.indexOf("check-launched")).toBeLessThan(events.indexOf("retrieve-start"));
      expect(events.indexOf("check-end")).toBeGreaterThan(events.indexOf("retrieve-start"));
    });

    it("does not wait for the check to finish before retrieval starts", async () => {
      const events: string[] = [];
      const locationCheckPromise = (async () => {
        events.push("check-start");
        await delay(50);
        events.push("check-end");
        return { isGeographicLocation: false, status: "ok" as const };
      })();

      await runLocationCheckWithRetrieval(locationCheckPromise, async () => {
        events.push("retrieve-start");
        return [];
      });

      expect(events).toEqual(["check-start", "retrieve-start", "check-end"]);
    });

    it("keeps the geo path when retrieval throws while the check is in flight", async () => {
      const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      const locationCheckPromise = (async () => {
        await delay(40);
        return { isGeographicLocation: true, status: "ok" as const };
      })();

      const result = await runLocationCheckWithRetrieval(locationCheckPromise, async () => {
        throw new Error("Pinecone down");
      });

      expect(result.location).toEqual({ isGeographicLocation: true, status: "ok" });
      expect(result.retrieved).toEqual([]);
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });

    it("rethrows a retrieval error when the in-flight check is false", async () => {
      const locationCheckPromise = (async () => {
        await delay(40);
        return { isGeographicLocation: false, status: "ok" as const };
      })();

      await expect(
        runLocationCheckWithRetrieval(locationCheckPromise, async () => {
          throw new Error("Pinecone down");
        })
      ).rejects.toThrow("Pinecone down");
    });
  });
});
