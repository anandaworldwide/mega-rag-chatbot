import { voteClickResult } from "@/utils/client/voteClick";

describe("voteClickResult", () => {
  test("upvote then undo resolves to vote 0", () => {
    expect(voteClickResult(0, true, false)).toEqual({ type: "vote", vote: 1 });
    expect(voteClickResult(1, true, false)).toEqual({ type: "vote", vote: 0 });
  });

  test("downvote opens feedback once per doc", () => {
    expect(voteClickResult(0, false, false)).toEqual({ type: "open_feedback" });
    expect(voteClickResult(0, false, true)).toEqual({ type: "ignore_feedback" });
    expect(voteClickResult(1, false, false)).toEqual({ type: "open_feedback" });
    expect(voteClickResult(-1, false, false)).toEqual({ type: "vote", vote: 0 });
  });
});
