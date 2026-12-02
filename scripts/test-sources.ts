import path from "node:path";
import dotenv from "dotenv";
import { TRUSTED_SOURCES } from "../config/sources";
import { tinyFishFetchBatch } from "../lib/tinyfish";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
dotenv.config({ path: path.resolve(process.cwd(), ".env") });

async function main() {
  if (!process.env.TINYFISH_API_KEY) {
    console.error("Error: TINYFISH_API_KEY is missing in .env.local");
    process.exit(1);
  }

  console.log(`Testing ${TRUSTED_SOURCES.length} trusted sources via TinyFish Fetch...\n`);

  const urls = TRUSTED_SOURCES.map((s) => s.url);
  const { pages, failedUrls } = await tinyFishFetchBatch(urls, {
    skipCache: true,
  });

  const rows = TRUSTED_SOURCES.map((source) => {
    const failedReason = failedUrls.get(source.url);
    const page = pages.get(source.url);
    const rawText = (page?.text ?? "").replace(/\s+/g, " ").trim();
    const chars = rawText.length;

    let status: "ok" | "thin" | "failed";
    if (failedReason) {
      status = "failed";
    } else if (chars >= 500) {
      status = "ok";
    } else {
      status = "thin";
    }

    const preview = failedReason
      ? `[ERROR: ${failedReason}]`
      : rawText.slice(0, 120);

    return {
      Name: source.name,
      Status: status,
      Chars: chars,
      Preview: preview,
    };
  });

  console.table(rows);

  const ok = rows.filter((r) => r.Status === "ok").length;
  const thin = rows.filter((r) => r.Status === "thin").length;
  const failed = rows.filter((r) => r.Status === "failed").length;
  console.log(`\nSummary: ${ok} ok, ${thin} thin, ${failed} failed (out of ${rows.length} sources).`);
}

main().catch((err) => {
  console.error("test-sources failed:", err);
  process.exit(1);
});
