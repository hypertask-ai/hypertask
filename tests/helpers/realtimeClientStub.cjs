function retainRealtimeChannel(client, name) {
  const channel = client.subscribe(name);
  const events = [];
  return {
    bind(event, listener) {
      events.push([event, listener]);
      channel.bind(event, listener);
    },
    get subscribed() {
      return channel.subscribed === true;
    },
    release() {
      for (const [event, listener] of events) channel.unbind(event, listener);
      client.unsubscribe(name);
    },
  };
}

module.exports = retainRealtimeChannel;
