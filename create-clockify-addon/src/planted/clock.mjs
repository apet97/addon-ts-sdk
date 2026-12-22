// Loaded into each test process of a planted-bug run. Every process starts at the same time of the clock, so a time that
// the add-on shows ("until 4:35 AM") does not differ between a run with a bug and a run without it.
const early = Number(process.env.CLOCKIFY_PLANTED_CLOCK ?? 0);
const RealDate = Date;
const realNow = RealDate.now;
RealDate.now = () => realNow() - early;
globalThis.Date = new Proxy(RealDate, {
  construct: (target, args, called) =>
    Reflect.construct(
      target,
      args.length ? args : [target.now()],
      called === globalThis.Date ? target : called,
    ),
  apply: (target) => new target(target.now()).toString(),
});
