// A tiny JSON-file database: bookings, SMS, reminder calls and call transcripts.
// One file, no database server, so `docker compose up` needs nothing else.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// holidays: closures added from the admin panel; followups: calls a person must return (2026-12-12).
const EMPTY = () => ({ bookings: [], sms: [], reminders: [], calls: [], holidays: [], followups: [] });

export class Store {
  constructor(file) {
    this.file = file;
    this.data = EMPTY();
    if (file && fs.existsSync(file)) {
      try { this.data = { ...EMPTY(), ...JSON.parse(fs.readFileSync(file, 'utf8')) }; }
      catch { this.data = EMPTY(); }
    }
  }

  isEmpty() {
    return !this.data.bookings.length && !this.data.calls.length;
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  reset() {
    this.data = EMPTY();
    this.save();
  }

  add(kind, item) {
    const row = { id: crypto.randomUUID().slice(0, 8), ...item };
    this.data[kind].push(row);
    this.save();
    return row;
  }

  remove(kind, id) {
    const before = this.data[kind].length;
    this.data[kind] = this.data[kind].filter((r) => r.id !== id);
    if (this.data[kind].length !== before) this.save();
    return this.data[kind].length !== before;
  }

  update(kind, id, patch) {
    const row = this.data[kind].find((r) => r.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    this.save();
    return row;
  }

  get(kind, id) {
    return this.data[kind].find((r) => r.id === id) || null;
  }

  list(kind) {
    return [...this.data[kind]];
  }

  // How many people already hold a token for this hospital, department, day and time.
  countBooked(hospitalId, dept, date, time) {
    return this.data.bookings.filter(
      (b) => b.status !== 'cancelled' && b.hospitalId === hospitalId && b.dept === dept && b.date === date && (!time || b.time === time),
    ).length;
  }
}
