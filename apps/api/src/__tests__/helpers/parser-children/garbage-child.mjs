/** Parser child stand-in: answers with something outside the protocol. */
process.once('message', () => {
  process.send({ type: 'result', result: { task: 'html', text: 42 } });
});
