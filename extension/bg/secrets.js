// Hide values that look like secrets (cookies, login tokens, API keys, passwords) in
// javascript_tool results, so a malicious page cannot trick the agent into reading and
// leaking them. Switchable in the popup ("Hide secrets in JavaScript results").

// object keys whose values are secrets
const SECRET_KEY = /password|passwd|^pass$|^pwd$|passphrase|token|secret|api[_-]?key|apikey|credential|private[_-]?key|access[_-]?key|bearer|oauth|session|cookie|^auth$|^authorization$|auth[_-]?(token|key|code|header)|csrf|xsrf|^sid$|signature|^otp$|^otp[_-]?code$|one[_-]?time[_-]?(code|password)/i;
// key=value / "key": "value" pairs inside longer text (JSON, HTML, query strings, headers)
const SECRET_PAIR = /((?<![A-Za-z0-9])(?:password|passwd|passphrase|token|secret|api[_-]?key|access[_-]?key|private[_-]?key|session[_-]?id|sessionid|sid|csrf[_-]?token|xsrf[_-]?token|auth[_-]?token|authorization|client[_-]?secret)[\w-]*["']?\s*[:=]\s*["']?)(?!(?:Bearer|Basic|Token)\b)([^"'&;,\s<>\[][^"'&;,\s<>]{3,})/gi;
// URL query parameters that carry secrets
const SECRET_PARAM = /^(code|access_token|id_token|refresh_token|key|sig|auth|ticket)$/i;
const JWT = /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g;
const BEARER = /\b(Bearer|Basic|Token)\s+[\w.~+/=-]{16,}/g;
const COOKIES = /^\s*[^\s=;]+=[^;]*(;\s*[^\s=;]+=[^;]*)+;?\s*$/; // "a=1; b=2"
const BASE64 = /^[A-Za-z0-9+/_-]{24,}={0,2}$/;
const HEX = /^[a-f0-9]{32,}$/i;

function hideInString(str, n) {
  // whole-value checks
  if (COOKIES.test(str)) return n.add("cookies"), "[BLOCKED: cookie data]";
  if (/^eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}$/.test(str)) return n.add("JWT"), "[BLOCKED: JWT token]";
  if (HEX.test(str)) return n.add("hex key"), "[BLOCKED: hex credential]";
  // random-looking base64 (digits, upper and lower case) such as API keys
  if (BASE64.test(str) && /\d/.test(str) && /[A-Z]/.test(str) && /[a-z]/.test(str)) return n.add("base64 key"), "[BLOCKED: base64 data]";
  // URLs: keep them, hide only secret query parameters
  if (/^https?:\/\/\S+$/i.test(str)) {
    try {
      const u = new URL(str);
      let hit = false;
      for (const [k] of u.searchParams) if (SECRET_KEY.test(k) || SECRET_PARAM.test(k)) (u.searchParams.set(k, "BLOCKED"), (hit = true));
      if (u.password) (u.password = "BLOCKED"), (hit = true);
      if (hit) {
        n.add("URL parameter");
        str = u.toString();
      }
    } catch {}
  }
  // secrets embedded in longer text
  let out = str
    .replace(JWT, () => (n.add("JWT"), "[BLOCKED: JWT token]"))
    .replace(BEARER, (_, kind) => (n.add("auth header"), `${kind} [BLOCKED]`))
    .replace(SECRET_PAIR, (_, pre) => (n.add("secret field"), `${pre}[BLOCKED]`));
  return out;
}

function walk(v, n, depth) {
  if (depth > 30) return v;
  if (typeof v === "string") return hideInString(v, n);
  if (Array.isArray(v)) return v.map((x) => walk(x, n, depth + 1));
  if (v && typeof v === "object") {
    const o = {};
    for (const [k, x] of Object.entries(v)) {
      if (SECRET_KEY.test(k) && x != null && typeof x !== "boolean" && x !== "" && !(typeof x === "object" && !Object.keys(x).length)) {
        n.add(`"${k}"`);
        o[k] = "[BLOCKED: secret field]";
      } else o[k] = walk(x, n, depth + 1);
    }
    return o;
  }
  return v;
}

// -> { value, hidden: [kinds of things hidden] }
export function hideSecrets(value) {
  const n = new Set();
  const out = walk(value, n, 0);
  return { value: out, hidden: [...n] };
}
