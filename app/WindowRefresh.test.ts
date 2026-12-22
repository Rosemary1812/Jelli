import { expect, test } from "nsh/test";
import { signal } from "nsh";
import { createWindowRefresh } from "./window-refresh";

test("sending waits for a successful page requested after reveal", () => {
  const hidden = signal(false);
  const window = createWindowRefresh(hidden);
  window.beginRead()();
  expect(window.pending()).toBe(false);
  const before = window.beginRead();
  hidden.set(true);
  const background = window.beginRead();
  expect(window.hidden()).toBe(true);
  hidden.set(false);
  before();
  background();
  expect(window.pending()).toBe(true);
  const current = window.beginRead();
  expect(window.pending()).toBe(true);
  current();
  expect(window.pending()).toBe(false);
});

test("a second hide invalidates the first reveal without blocking the new read", () => {
  const hidden = signal(false);
  const window = createWindowRefresh(hidden);
  const previous = window.beginRead();
  hidden.set(true);
  expect(window.hidden()).toBe(true);
  hidden.set(false);
  const first = window.beginRead();
  hidden.set(true);
  expect(window.hidden()).toBe(true);
  hidden.set(false);
  previous();
  first();
  expect(window.pending()).toBe(true);
  window.beginRead()();
  expect(window.pending()).toBe(false);
});
