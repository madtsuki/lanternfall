// What kind of device is this? Phones and tablets get the controller; desktops get the big screen.
// Shared by the game (index.html) and the phone controller (pad.html), so it must not import the sim.

/** true on phones and tablets, including iPads that report themselves as a Mac */
export function isHandheld(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  if (nav.userAgentData?.mobile) return true;
  const ua = navigator.userAgent;
  if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(ua)) return true;
  if (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return true; // iPadOS desktop-mode UA
  // touch-only screens with no mouse or trackpad at all
  return matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
}
