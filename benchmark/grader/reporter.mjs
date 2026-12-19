// node:test reporter: one JSON line per finished test, with its defect category on failure.
export default async function* reporter(source) {
  for await (const { type, data } of source) {
    if (
      (type !== "test:pass" && type !== "test:fail") ||
      data.details?.type === "suite"
    )
      continue;
    if (data.nesting > 0) continue;
    const error = data.details?.error;
    const cause = error?.cause ?? error;
    const hook = /before|after/.test(String(error?.failureType ?? ""));
    yield (
      JSON.stringify({
        name: data.name,
        file: data.file,
        passed: type === "test:pass",
        ...(type === "test:fail" && {
          category: cause?.category ?? (hook ? "setup" : "other"),
          message: String(cause?.message ?? error?.message ?? "").slice(0, 600),
        }),
      }) + "\n"
    );
  }
}
