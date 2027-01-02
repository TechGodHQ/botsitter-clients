test('URL constructor available in test env', () => {
  const u = new URL('https://botsitter.example.invalid');
  expect(u.protocol).toBe('https:');
  expect(u.hostname).toBe('botsitter.example.invalid');
});
