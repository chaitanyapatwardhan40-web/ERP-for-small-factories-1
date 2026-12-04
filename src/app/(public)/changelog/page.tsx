import fs from "node:fs";
import path from "node:path";
import { Markdown } from "@/lib/markdown";

export const metadata = { title: "What changed" };
export const dynamic = "force-dynamic";

export default function ChangelogPage() {
  let text = "";
  try {
    text = fs.readFileSync(path.join(process.cwd(), "CHANGELOG.md"), "utf8");
  } catch {
    text = "# What changed\n\nNo changelog has been published yet.";
  }
  return (
    <div className="max-w-3xl">
      <p className="text-sm text-ink-2">Every release, newest first. Updates apply themselves; there is nothing to install.</p>
      <Markdown text={text} />
    </div>
  );
}
