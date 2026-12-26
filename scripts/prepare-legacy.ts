import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Path, pipe } from "effect";

// The published 0.4.0 /workflows entry builds its graph at import time. A hoisted platform 4 would
// reject its ungrouped agents. Keep its source, including the generated routes and package identity,
// on its own platform peer in both the library build and the TypeScript consumed by organizations.
const prepare = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entry = yield* path.fromFileUrl(new URL(import.meta.resolve("comment-answering-v04/workflows")));
  const source = path.dirname(path.dirname(entry));
  const target = path.resolve("src/generated/v04");
  for (const folder of ["", "steps", "generated"]) {
    const directory = path.join(source, folder);
    yield* fs.makeDirectory(path.join(target, folder), { recursive: true });
    for (const file of yield* fs.readDirectory(directory)) {
      if (!file.endsWith(".ts")) continue;
      const code = yield* fs.readFileString(path.join(directory, file));
      yield* fs.writeFileString(path.join(target, folder, file), code.replaceAll('from "@jive-sh/workflow-platform"', 'from "workflow-platform-v1"'));
    }
  }
});

await pipe(prepare, Effect.provide(BunServices.layer), Effect.runPromise);
