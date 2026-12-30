# Health contract prototype

Run the pure tests from the repository root with Node.

```sh
node --test scripts/health-readiness-core.test.mjs
```

The app-local pure module exposes a classifier for the raw target and method received at the app boundary, fixed response data, the expected response data for an image probe, and a readiness coordinator. Only exact GET or HEAD health targets qualify. A single ASCII decode plus slash and dot normalization is used only to reject aliases. A pass result leaves downstream routing to the caller. The 20 classifier rows come from the reviewed bd-84b contract oracle. The tests also check response data and the readiness coordinator with controlled promises.

The caller supplies an absolute monotonic clock, a scheduler that invokes its callback at or after the provided deadline and returns a cleanup function, startup and listening markers, one or two adapters, a positive finite budget, a positive integer waiter limit, and a finite nonnegative `minStartSpacingMs`. Zero explicitly disables spacing. The clock and marker functions are synchronous observations. Each adapter gets the same immutable generation and deadline. Its returned promise must settle when its own local operation settles. Only the boolean `true` counts as positive, and every configured adapter must be positive for readiness.

Spacing applies between admitted fresh generations. An admitted start consumes the interval before scheduling or running adapter work, even if it fails immediately. When idle, a request before the next permitted start receives 503 immediately. Eligible joiners keep the open generation's deadline, and closed generations keep their local work through settlement. Rejected requests do not queue a successor or refresh the interval. The disconnect function removes its waiter, and connected waiters receive at most one response attempt. Each new generation starts without cached readiness.

Response, cancellation and deadline cleanup callbacks can return a Promise or thenable. The core contains callback failures without waiting for these notifications. Cancellation does not release a slot. Only settlement of that adapter's start result does.

The pure core contains no HTTP server, dependency clients, image entrypoint, or production defaults. Local adapter settlement gives no guarantee that downstream work has ended. Server startup, Mongo and search checks, HTTP routing and encoding, cold deadlines, real cancellation, load, and image behavior still require separate policy decisions and integration proof.

## Initial app source binding

The app server entry now imports this core from its app-local location and supplies an unmounted handler, startup and listener markers, and a single read on the existing inventory collection. The source candidate requires one successful primary read with an ID-only projection. A readable empty collection succeeds. The response carries no item data. Existing search initialization remains part of startup. A 200 does not establish ongoing search availability, journal coverage, freshness, write access or durability.

The initial source parameters are a 1,000 ms generation budget, eight waiters and 1,000 ms between fresh generation starts. These values still need hosted timing and load evidence. Run the injected boundary controls with `node --test scripts/health-endpoints.test.mjs`. They do not start Meteor or make requests. Build and client exclusion, real HTTP and driver behavior, and image and traffic acceptance remain separate.
