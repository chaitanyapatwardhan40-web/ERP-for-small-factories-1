/**
 * What a new password must be: long enough, not one of the passwords every
 * guesser tries first, and not the person's own email or name. No rules about
 * symbols or capitals: length beats them.
 */
export const MIN_PASSWORD = 10;

const COMMON = new Set(
  [
    "1234567890", "12345678910", "123456789a", "1234567890a", "0123456789", "1q2w3e4r5t", "1qaz2wsx3edc", "qwertyuiop", "asdfghjkl;", "zxcvbnm123",
    "password1", "password12", "password123", "password1234", "password!", "passw0rd123", "p@ssword123", "p@ssw0rd123", "letmein123", "welcome123",
    "welcome1234", "iloveyou12", "sunshine12", "princess12", "football12", "baseball12", "superman12", "trustno1234", "changeme123", "administrator",
    "admin12345", "admin123456", "qwerty1234", "qwerty12345", "qwerty123456", "abc1234567", "abcdefghij", "aaaaaaaaaa", "1111111111", "0000000000",
    "monkey1234", "dragon1234", "master1234", "shadow1234", "michael123", "jennifer12", "computer12", "whatever12", "starwars12", "freedom123",
    "kitwise123", "kitwise1234", "kitwise-demo", "company123", "business123", "summer2025", "summer2026", "winter2025", "winter2026", "spring2026",
  ].map((p) => p.toLowerCase()),
);

/** The problem with a new password, in a sentence, or null when it will do. */
export function passwordProblem(password: string, who: { email?: string | null; name?: string | null } = {}): string | null {
  const p = password ?? "";
  if (p.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters; a short phrase is easiest to remember.`;
  if (p.length > 200) return "Use at most 200 characters.";
  const lower = p.toLowerCase();
  if (COMMON.has(lower)) return "That password is one of the first ones guessers try. Pick another.";
  if (/^(.)\1+$/.test(p)) return "A password made of one repeated character is too easy to guess.";
  if (/^(0123456789|1234567890|abcdefghij|qwertyuiop)/.test(lower) && new Set(lower).size < 12) return "A run of keys in order is too easy to guess.";
  const local = (who.email ?? "").split("@")[0]?.toLowerCase() ?? "";
  if (local.length >= 4 && lower.includes(local)) return "Leave your email address out of the password.";
  const name = (who.name ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (name.length >= 4 && lower.replace(/[^a-z]/g, "") === name) return "Your name alone is too easy to guess.";
  return null;
}
