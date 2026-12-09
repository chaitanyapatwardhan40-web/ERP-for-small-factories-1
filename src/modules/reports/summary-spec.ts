/**
 * A number question as a spec: a measure, broken down by one thing, over a
 * period. Pure: shared by the parser, the page, the saved view and the chart.
 */
export const MEASURES = ["sales", "orders", "purchases", "payments", "hours"] as const;
export type Measure = (typeof MEASURES)[number];
export const BYS = ["customer", "item", "vendor", "rep", "project", "person", "month", "week"] as const;
export type By = (typeof BYS)[number];
export const PERIODS = ["this_week", "last_week", "this_month", "last_month", "this_quarter", "last_quarter", "this_year", "last_year", "last_30_days", "last_90_days", "last_12_months"] as const;
export type SummarySpec = { measure: Measure; by: By; period: string };

export const MEASURE_WORDS: Record<Measure, string> = {
  sales: "Sales",
  orders: "Orders taken",
  purchases: "Purchases",
  payments: "Payments received",
  hours: "Hours logged",
};
export const BY_WORDS: Record<By, string> = {
  customer: "customer",
  item: "product",
  vendor: "vendor",
  rep: "sales rep",
  project: "project",
  person: "person",
  month: "month",
  week: "week",
};
export const PERIOD_WORDS: Record<(typeof PERIODS)[number], string> = {
  this_week: "this week",
  last_week: "last week",
  this_month: "this month",
  last_month: "last month",
  this_quarter: "this quarter",
  last_quarter: "last quarter",
  this_year: "this year",
  last_year: "last year",
  last_30_days: "the last 30 days",
  last_90_days: "the last 90 days",
  last_12_months: "the last 12 months",
};

/** What each measure can be broken down by. */
export const ALLOWED: Record<Measure, By[]> = {
  sales: ["customer", "item", "rep", "month", "week"],
  orders: ["customer", "item", "rep", "month", "week"],
  purchases: ["vendor", "item", "month", "week"],
  payments: ["customer", "month", "week"],
  hours: ["project", "person", "customer", "month", "week"],
};

export const isTime = (by: By) => by === "month" || by === "week";

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (s: string) => new Date(`${s}T12:00:00Z`);
const shift = (s: string, days: number) => iso(new Date(utc(s).getTime() + days * 86_400_000));
const monthEnd = (y: number, m: number) => iso(new Date(Date.UTC(y, m, 0, 12)));
const fmt = (s: string, year = true) => utc(s).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });

export function validPeriod(p: string): boolean {
  return (PERIODS as readonly string[]).includes(p) || /^\d{4}(-q[1-4]|-\d{2})?$/.test(p);
}

/** The dates a period covers, as of a day, with the words for it. */
export function periodRange(period: string, asOf: string): { from: string; to: string; words: string } {
  const d = utc(asOf);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const q = Math.floor((m - 1) / 3);
  const monday = shift(asOf, -((d.getUTCDay() + 6) % 7));
  const span = (from: string, to: string, words: string) => ({ from, to, words: `${words} (${fmt(from, from.slice(0, 4) !== to.slice(0, 4))} to ${fmt(to)})` });
  switch (period) {
    case "this_week":
      return span(monday, shift(monday, 6), "this week");
    case "last_week":
      return span(shift(monday, -7), shift(monday, -1), "last week");
    case "this_month":
      return span(`${y}-${pad(m)}-01`, monthEnd(y, m), "this month");
    case "last_month": {
      const [ly, lm] = m === 1 ? [y - 1, 12] : [y, m - 1];
      return span(`${ly}-${pad(lm)}-01`, monthEnd(ly, lm), "last month");
    }
    case "this_quarter":
      return span(`${y}-${pad(q * 3 + 1)}-01`, monthEnd(y, q * 3 + 3), "this quarter");
    case "last_quarter": {
      const [ly, lq] = q === 0 ? [y - 1, 3] : [y, q - 1];
      return span(`${ly}-${pad(lq * 3 + 1)}-01`, monthEnd(ly, lq * 3 + 3), "last quarter");
    }
    case "this_year":
      return span(`${y}-01-01`, `${y}-12-31`, "this year");
    case "last_year":
      return span(`${y - 1}-01-01`, `${y - 1}-12-31`, "last year");
    case "last_30_days":
      return span(shift(asOf, -29), asOf, "the last 30 days");
    case "last_90_days":
      return span(shift(asOf, -89), asOf, "the last 90 days");
    case "last_12_months": {
      const [fy, fm] = m === 12 ? [y, 1] : [y - 1, m + 1];
      return span(`${fy}-${pad(fm)}-01`, monthEnd(y, m), "the last 12 months");
    }
  }
  const qm = period.match(/^(\d{4})-q([1-4])$/);
  if (qm) {
    const [qy, qq] = [Number(qm[1]), Number(qm[2]) - 1];
    return span(`${qy}-${pad(qq * 3 + 1)}-01`, monthEnd(qy, qq * 3 + 3), `Q${qq + 1} ${qy}`);
  }
  const mm = period.match(/^(\d{4})-(\d{2})$/);
  if (mm) {
    const [my, mo] = [Number(mm[1]), Number(mm[2])];
    return span(`${my}-${pad(mo)}-01`, monthEnd(my, mo), `${MONTHS[mo - 1][0].toUpperCase()}${MONTHS[mo - 1].slice(1)} ${my}`);
  }
  if (/^\d{4}$/.test(period)) return span(`${period}-01-01`, `${period}-12-31`, period);
  return periodRange("this_year", asOf);
}

/** The period a question names, if it names one. */
function periodIn(t: string, asOf: string): string | null {
  if (/\b(this|current) week\b/.test(t)) return "this_week";
  if (/\blast week\b/.test(t)) return "last_week";
  if (/\b(this|current) month\b|\bmonth to date\b|\bmtd\b/.test(t)) return "this_month";
  if (/\blast month\b/.test(t)) return "last_month";
  if (/\b(this|current) quarter\b|\bquarter to date\b|\bqtd\b/.test(t)) return "this_quarter";
  if (/\blast quarter\b/.test(t)) return "last_quarter";
  if (/\b(this|current) year\b|\byear to date\b|\bytd\b/.test(t)) return "this_year";
  if (/\blast year\b/.test(t)) return "last_year";
  if (/\b(last|past) (30 days|month or so)\b/.test(t)) return "last_30_days";
  if (/\b(last|past) (90 days|3 months|three months)\b/.test(t)) return "last_90_days";
  if (/\b(last|past) (12|twelve) months\b|\bpast year\b/.test(t)) return "last_12_months";
  const y = Number(asOf.slice(0, 4));
  const quarter = t.match(/\bq([1-4])(?:\s*(?:of\s*)?(20\d\d))?\b/);
  if (quarter) {
    const qy = quarter[2] ? Number(quarter[2]) : Number(quarter[1]) * 3 - 2 > Number(asOf.slice(5, 7)) ? y - 1 : y;
    return `${qy}-q${quarter[1]}`;
  }
  const month = t.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?:\s+(20\d\d))?/);
  if (month && !/\bmay (i|we)\b/.test(t)) {
    const i = MONTHS.findIndex((n) => n.startsWith(month[1].slice(0, 3)));
    const my = month[2] ? Number(month[2]) : i + 1 > Number(asOf.slice(5, 7)) ? y - 1 : y;
    return `${my}-${pad(i + 1)}`;
  }
  const year = t.match(/ (?:in |for |during )?(20\d\d)(?= )/);
  if (year) return year[1];
  return null;
}

/**
 * "sales by customer this quarter", "top vendors last year", "hours by
 * project in November": the spec, or null when the words do not ask for a
 * breakdown of a number.
 */
export function parseSummary(text: string, asOf: string): SummarySpec | { problem: string } | null {
  const t = ` ${text.toLowerCase().replace(/[?.!,]/g, " ").replace(/\s+/g, " ")} `;
  // Lists by state are screens, not sums; what we pay out is in the bills, by vendor.
  if (/\b(open|late|overdue|draft|unshipped) orders\b/.test(t) || /\bpayments? (to|made)\b/.test(t)) return null;
  let measure: Measure | null = null;
  if (/\b(hours|time (logged|spent|booked))\b/.test(t)) measure = "hours";
  else if (/\b(payments?|collected|collections|cash (in|received|collected))\b/.test(t)) measure = "payments";
  else if (/\b(purchases|purchasing|spend|spent|bought|buying|vendor bills|bills)\b/.test(t)) measure = "purchases";
  else if (/\b(orders taken|order intake|bookings|booked)\b/.test(t) || (/\borders\b/.test(t) && !/\b(open|late|overdue|draft|unshipped) orders\b/.test(t))) measure = "orders";
  else if (/\b(sales|revenue|sold|invoiced|turnover|income|sell)\b/.test(t)) measure = "sales";
  let by: By | null = null;
  if (/\b(by|per|each|for each|top|biggest|best) (customers?|clients?|accounts?)\b/.test(t)) by = "customer";
  else if (/\b(by|per|each|for each|top|biggest|best) (products?|items?|skus?|parts?)\b|\bbest sellers?\b/.test(t)) by = "item";
  else if (/\b(by|per|each|for each|top|biggest) (vendors?|suppliers?)\b/.test(t)) by = "vendor";
  else if (/\b(by|per|each|for each|top|best) (reps?|sales ?reps?|salespeople|salesperson|sellers?)\b/.test(t)) by = "rep";
  else if (/\b(by|per|each|for each|top|biggest) (projects?|jobs?)\b/.test(t)) by = "project";
  else if (/\b(by|per|each|for each) (person|people|employees?|staff|worker|who)\b/.test(t)) by = "person";
  else if (/\b(by|per|each|every) month\b|\bmonthly\b|\bmonth by month\b/.test(t)) by = "month";
  else if (/\b(by|per|each|every) week\b|\bweekly\b|\bweek by week\b/.test(t)) by = "week";
  const period = periodIn(t, asOf);
  const asks = /\b(how much|how many|total|sum|what were|what was|what did|show|chart|graph|breakdown|break down)\b/.test(t);
  if (!measure && !by) return null;
  if (!by && !(measure && (period || asks))) return null;
  if (!measure) measure = by === "vendor" ? "purchases" : by === "project" || by === "person" ? "hours" : "sales";
  if (!by) {
    // A month or less is told by week; anything longer by month.
    const r = periodRange(period ?? "last_12_months", asOf);
    by = Date.parse(r.to) - Date.parse(r.from) <= 31 * 86_400_000 ? "week" : "month";
  }
  if (!ALLOWED[measure].includes(by)) {
    return { problem: `${MEASURE_WORDS[measure]} can be broken down by ${ALLOWED[measure].map((b) => BY_WORDS[b]).join(", ").replace(/, ([^,]+)$/, " or $1")}.` };
  }
  return { measure, by, period: period ?? (by === "month" ? "last_12_months" : by === "week" ? "last_90_days" : "this_year") };
}

export function specOf(params: Record<string, string | undefined>): SummarySpec | null {
  const measure = params.measure as Measure;
  const by = params.by as By;
  const period = params.period ?? "this_year";
  if (!(MEASURES as readonly string[]).includes(measure) || !(BYS as readonly string[]).includes(by) || !ALLOWED[measure].includes(by) || !validPeriod(period)) return null;
  return { measure, by, period };
}

export const specParams = (s: SummarySpec) => ({ measure: s.measure, by: s.by, period: s.period });
export const specHref = (s: SummarySpec) => `/summary?measure=${s.measure}&by=${s.by}&period=${s.period}`;
export function specTitle(s: SummarySpec, asOf: string): string {
  return `${MEASURE_WORDS[s.measure]} by ${BY_WORDS[s.by]}, ${periodRange(s.period, asOf).words}`;
}
