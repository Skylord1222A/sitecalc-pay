import fs from "node:fs";
import path from "node:path";

export class ReportStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, "state.json");
    this.state = { version: 1, reports: {} };
    fs.mkdirSync(dataDir, { recursive: true });
    this.load();
  }

  load() {
    if (!fs.existsSync(this.file)) return;
    const text = fs.readFileSync(this.file, "utf8");
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new Error(`Could not parse ${this.file}: ${error.message}`);
    }
    if (!parsed || typeof parsed !== "object" || !parsed.reports || typeof parsed.reports !== "object") {
      throw new Error(`Unexpected state format in ${this.file}`);
    }
    this.state = {
      version: parsed.version ?? 1,
      reports: parsed.reports,
    };
  }

  has(reportId) {
    return Object.prototype.hasOwnProperty.call(this.state.reports, reportId);
  }

  get(reportId) {
    return this.state.reports[reportId] ?? null;
  }

  put(report) {
    this.state.reports[report.id] = report;
    this.persist();
    return report;
  }

  persist() {
    const tempFile = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify(this.state, null, 2), "utf8");
    fs.renameSync(tempFile, this.file);
  }
}
