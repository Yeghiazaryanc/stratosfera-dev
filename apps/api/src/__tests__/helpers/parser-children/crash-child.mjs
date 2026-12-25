/** Parser child stand-in: starts, then exits without an answer. */
process.send({ type: 'started', oomScoreRaised: false }, () => process.exit(3));
