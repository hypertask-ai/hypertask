function fakeExpiringRedis() {
  let now = 0;
  const store = new Map();
  const live = (key) => {
    const entry = store.get(key);
    if (entry && entry.expiresAt <= now) store.delete(key);
    return store.get(key);
  };
  return {
    advance(seconds) {
      now += seconds;
    },
    ttls() {
      return [...store.keys()].filter(live).map((key) => store.get(key).expiresAt - now);
    },
    async set(key, value, ...flags) {
      const upper = flags.map((flag) => String(flag).toUpperCase());
      if (upper.includes("NX") && live(key)) return null;
      const ex = upper.indexOf("EX");
      store.set(key, { value, expiresAt: ex === -1 ? Infinity : now + Number(flags[ex + 1]) });
      return "OK";
    },
  };
}

module.exports = { fakeExpiringRedis };
