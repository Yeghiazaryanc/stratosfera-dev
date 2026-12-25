/** Parser child stand-in: reports how it was started. */
process.once('message', () => {
  process.send({
    type: 'result',
    result: {
      task: 'html',
      title: JSON.stringify(process.execArgv),
      description: JSON.stringify(Object.keys(process.env)),
      text: JSON.stringify(process.argv.slice(2)),
    },
  });
});
