// OP closures: fixed ones in data/hospital.json plus any added from the admin
// panel (store 'holidays'). A closed day never gets a slot (2026-12-12).

export function allHolidays(hospitals, store) {
  const fixed = (hospitals.holidays || []).map((h) => ({ ...h, source: 'fixed' }));
  const added = store.list('holidays').map((h) => ({ ...h, source: 'admin' }));
  return [...fixed, ...added].sort((a, b) => a.date.localeCompare(b.date));
}

const covers = (h, hospitalId) => h.hospitals === 'all' || (Array.isArray(h.hospitals) && h.hospitals.includes(hospitalId));

export function holidayOn(hospitals, store, hospitalId, date) {
  return allHolidays(hospitals, store).find((h) => h.date === date && covers(h, hospitalId)) || null;
}
