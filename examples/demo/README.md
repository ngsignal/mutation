# @ngsignal/mutation demo

A small Angular app showing `mutation()`, `rxMutation()` and `httpMutation()` through
interactive examples. Each page in the sidebar covers one feature. The API calls are simulated
with a delay ([fake-api.ts](src/app/shared/fake-api.ts),
[fake-http-backend.ts](src/app/shared/fake-http-backend.ts)), so pending states and racing
requests are easy to try.

[Open it live](https://ngsignal.github.io/mutation/) or
[edit it on StackBlitz](https://stackblitz.com/github/ngsignal/mutation/tree/demo/examples/demo).
Both show the latest release.

## Running it

It uses the library of this repository, so build that first, from the root:

```bash
npm ci
npm run build
cd examples/demo
npm ci
npm start
```

Then open `http://localhost:4200`.
