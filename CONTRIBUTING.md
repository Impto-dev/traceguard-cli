# Contributing

## Run the checks

```sh
npm ci
npm run check
```

This runs the type check, build and tests. The dashboard tests need Chrome or Edge. Tests use only made-up settings in temporary folders, so never add real ones.

## Add another agent

Each agent is one adapter in `src/adapters`.

1. Read the agent's official docs for its config files, their order and its permission rules.
2. Write an `Adapter` (see `src/adapters/types.ts`). It gets a `ScanContext` and returns grants, facts and fixes. Read files only through `ctx.reader`.
3. Hide values as you read them, with the helpers in `src/safe.ts`. Raw values must not leave the file that reads them.
4. Add its id in `src/model.ts` and the adapter to the list in `src/scan.ts`. The risk rules and screens then work without changes.
5. Add made-up settings to `test/samples.ts`, the exact access you expect to `test/expected.ts`, and fake secrets to `test/leaks.ts`.
