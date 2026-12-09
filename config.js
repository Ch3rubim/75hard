// Settings for the 75 Hard tracker.
// Leave SUPABASE_URL empty to run in demo mode (data stays on this device only).
window.APP_CONFIG = {
  SUPABASE_URL: "https://yszqhosnnjvfiwbjqjim.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_VbsZJ9090DbKvtY2q0dwvg_94N8ikZf", // publishable key: safe to be public
  VAPID_PUBLIC_KEY: "BBeQUA1RV_dLfaNXfU0PMTmgOZej3x0zV0TeXBrgYoaZYahl6aRtzRaC5CRV09XDtDYSt64R0gIvrTIYsCYbIL0", // notifications: public half of the sending key

  SOFT_START: "2026-12-01", // optional 75 Soft warm-up
  SOFT_END:   "2026-12-31",
  HARD_START: "2027-01-01",
  HARD_END:   "2027-03-16", // 75 days, dinner together
  PLAN_DUE:   "2026-12-28", // diet, changes and how to encourage you
};
