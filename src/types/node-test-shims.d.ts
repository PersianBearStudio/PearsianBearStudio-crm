/**
 * Minimal ambient declarations for Node's built-in test runner and assert
 * module, so the unit tests type-check WITHOUT adding @types/node (the
 * architecture keeps dependencies at the bare minimum).
 *
 * Runtime: `npm test` -> `node --test` on Node >= 22.18, which strips
 * TypeScript types natively (erasable syntax only).
 */

declare module 'node:test' {
  export function test(name: string, fn: () => void | Promise<void>): void;
  export function describe(name: string, fn: () => void): void;
  export function it(name: string, fn: () => void | Promise<void>): void;
}

declare module 'node:assert/strict' {
  interface StrictAssert {
    strictEqual(actual: unknown, expected: unknown, message?: string): void;
    deepStrictEqual(actual: unknown, expected: unknown, message?: string): void;
    notStrictEqual(actual: unknown, expected: unknown, message?: string): void;
    ok(value: unknown, message?: string): asserts value;
  }
  const assert: StrictAssert;
  export default assert;
}
