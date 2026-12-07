// IPv4 entries as typed in the IP justification form's "No of IP address" column: single addresses,
// CIDR blocks or ranges, separated by commas (or new lines / semicolons).
//   103.10.20.5          single
//   103.10.20.0/29       block (8 addresses)
//   103.10.20.5-103.10.20.9 or 103.10.20.5 - 9   range (5 addresses)

const OCTET = "(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4 = new RegExp(`^${OCTET}\\.${OCTET}\\.${OCTET}\\.${OCTET}$`);

const toNumber = (ip) => ip.split(".").reduce((n, octet) => n * 256 + Number(octet), 0);

/**
 * Parses one entry. Returns { value, type: "IP" | "CIDR" | "Range", count } or null when it isn't valid.
 * value is the normalised text (spaces removed, a short range end written out in full).
 */
const parseEntry = (raw) => {
  const text = raw.replace(/\s+/g, "");
  if (IPV4.test(text)) return { value: text, type: "IP", count: 1 };

  const cidr = text.match(/^([\d.]+)\/(\d{1,2})$/);
  if (cidr) {
    const prefix = Number(cidr[2]);
    if (!IPV4.test(cidr[1]) || prefix > 32) return null;
    return { value: text, type: "CIDR", count: 2 ** (32 - prefix) };
  }

  const range = text.match(/^([\d.]+)-([\d.]+)$/);
  if (range) {
    const start = range[1];
    // "103.10.20.5-9": the end repeats the start's first octets.
    const endParts = range[2].split(".");
    const end = [...start.split(".").slice(0, 4 - endParts.length), ...endParts].join(".");
    if (!IPV4.test(start) || !IPV4.test(end)) return null;
    const count = toNumber(end) - toNumber(start) + 1;
    if (count < 1) return null;
    return { value: `${start}-${end}`, type: "Range", count };
  }
  return null;
};

/**
 * @param {string} text - entries separated by commas, semicolons or new lines
 * @returns {{ entries: {value: string, type: string, count: number}[], invalid: string[], text: string }}
 *   text is the normalised list ("a, b, c") to store and print.
 */
const parseIpList = (text) => {
  const raw = String(text || "").split(/[,;\n]+/).map((part) => part.trim()).filter(Boolean);
  const entries = [];
  const invalid = [];
  for (const part of raw) {
    const entry = parseEntry(part);
    if (entry) entries.push(entry);
    else invalid.push(part);
  }
  return { entries, invalid, text: entries.map((e) => e.value).join(", ") };
};

module.exports = { parseIpList };
