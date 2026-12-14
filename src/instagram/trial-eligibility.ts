export const MIN_TRIAL_REEL_FOLLOWERS = 200;

/** Require a fresh, valid follower count. Never use a cached count for a Trial Reel. */
export function canScheduleTrialReel(followers: number | null | undefined): boolean {
  return typeof followers === 'number' && Number.isSafeInteger(followers) && followers >= MIN_TRIAL_REEL_FOLLOWERS;
}
