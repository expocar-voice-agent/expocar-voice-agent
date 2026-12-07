function easterSunday(year) {
  // Gregorian computus; Easter Monday moves each year.
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = (h + l - 7 * m + 114) % 31 + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

export function italianHoliday(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  const { year, month, day } = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const fixed = {
    "01-01": "Capodanno", "01-06": "Epifania", "04-25": "Liberazione",
    "05-01": "Festa del Lavoro", "06-02": "Festa della Repubblica",
    "08-15": "Ferragosto", "11-01": "Ognissanti", "12-08": "Immacolata",
    "12-25": "Natale", "12-26": "Santo Stefano"
  };
  const key = `${month}-${day}`;
  if (fixed[key]) return fixed[key];
  if (Number(year) >= 2026 && key === "10-04") return "San Francesco d'Assisi";
  const easter = easterSunday(Number(year));
  const currentDay = Date.UTC(Number(year), Number(month) - 1, Number(day));
  if (currentDay === easter.getTime()) return "Pasqua";
  if (currentDay === easter.getTime() + 86400000) return "Lunedi dell'Angelo";
  return "";
}

export function transferAvailability(date = new Date(), { openHour = 10, closeHour = 19 } = {}) {
  const holiday = italianHoliday(date);
  if (holiday) return { open: false, reason: "holiday", holiday };
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Rome", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false
  }).formatToParts(date);
  const data = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const minutes = Number(data.hour) * 60 + Number(data.minute);
  const open = !["Sat", "Sun"].includes(data.weekday)
    && minutes >= openHour * 60 && minutes < closeHour * 60;
  return { open, reason: open ? "" : "outside_hours", holiday: "" };
}
