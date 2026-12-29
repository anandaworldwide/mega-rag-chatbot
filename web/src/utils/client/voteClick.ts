export type VoteClickResult = { type: "open_feedback" } | { type: "ignore_feedback" } | { type: "vote"; vote: 0 | 1 };

/**
 * Resolve a thumbs click against the current local vote.
 * Downvote from a non-downvoted answer opens one feedback modal.
 */
export function voteClickResult(currentVote: number, isUpvote: boolean, feedbackOpenForDoc: boolean): VoteClickResult {
  if (!isUpvote) {
    if (currentVote === -1) {
      return { type: "vote", vote: 0 };
    }
    if (feedbackOpenForDoc) {
      return { type: "ignore_feedback" };
    }
    return { type: "open_feedback" };
  }
  return { type: "vote", vote: currentVote === 1 ? 0 : 1 };
}
