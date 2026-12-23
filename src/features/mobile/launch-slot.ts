// A link that has sat longer than this is rebuilt instead of opened.
export const MAX_LINK_AGE_MS = 60_000;

// At most half of the time to expiry, so the wallet still has the rest to answer.
export const maxLinkAge = (expiresAt: number | undefined, builtAt: number): number =>
  expiresAt === undefined ? MAX_LINK_AGE_MS : Math.min(MAX_LINK_AGE_MS, (expiresAt - builtAt) / 2);

// Holds the one link ready to be opened. The wallet accepts a request id once, so `take` consumes it.
export class LaunchSlot<T extends { payload: { expiresAt?: number } }> {
  private held: { link: T; token: object; deadline: number } | null = null;

  // Returns how long the link stays usable.
  put(link: T, token: object, now = Date.now()): number {
    const age = maxLinkAge(link.payload.expiresAt, now);
    this.held = { link, token, deadline: now + age };
    return age;
  }

  // Null when there is no link for these inputs that is still fresh.
  take(token: object, now = Date.now()): T | null {
    const held = this.held;
    this.held = null;
    return held && held.token === token && now <= held.deadline ? held.link : null;
  }
}
