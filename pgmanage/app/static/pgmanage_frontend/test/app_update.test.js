import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { showToast } from "@src/notification_control";
import { messageModalStore, tabsStore } from "@src/stores/stores_initializer";

vi.mock("vue-toast-notification", () => ({
  useToast: () => ({
    open: ({ message }) => {
      const toast = document.createElement("div");
      toast.className = "test-toast";
      toast.innerHTML = message;
      document.body.appendChild(toast);
      return { dismiss: () => toast.remove() };
    },
  }),
}));

vi.mock("@src/notification_control", () => ({
  showToast: vi.fn(),
}));

vi.mock("@src/stores/stores_initializer", () => ({
  messageModalStore: { showModal: vi.fn() },
  tabsStore: { hasAnyUnsavedChanges: false },
}));

function dispatchMessage(data, source) {
  window.dispatchEvent(new MessageEvent("message", { data, source }));
}

function toasts() {
  return document.querySelectorAll(".test-toast");
}

function clickButton(label) {
  [...document.querySelectorAll(".test-toast button")]
    .find((button) => button.textContent === label)
    .click();
}

describe("app_update.js", () => {
  let hostWindow;

  beforeAll(async () => {
    await import("@src/app_update");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    document.querySelectorAll(".test-toast").forEach((toast) => toast.remove());
    tabsStore.hasAnyUnsavedChanges = false;
    hostWindow = { postMessage: vi.fn() };
    dispatchMessage({ type: "pgmanage:desktop-host-ready" }, hostWindow);
  });

  it("asks the desktop host for an update check when the host is ready", () => {
    expect(hostWindow.postMessage).toHaveBeenCalledWith(
      { type: "pgmanage:update-check" },
      "*",
    );
  });

  it("shows the available version with a release notes link", () => {
    dispatchMessage({
      type: "pgmanage:update-available",
      version: "1.7",
      currentVersion: "1.6.1",
      releaseUrl: "https://github.com/commandprompt/Audax-Data-Manager/releases/tag/1.7-release",
    });

    expect(toasts()).toHaveLength(1);
    expect(toasts()[0].textContent).toContain("1.7 is available (you have 1.6.1)");
    expect(toasts()[0].querySelector("a").getAttribute("href")).toBe(
      "https://github.com/commandprompt/Audax-Data-Manager/releases/tag/1.7-release",
    );
  });

  it("escapes the version text", () => {
    dispatchMessage({
      type: "pgmanage:update-available",
      version: "<img src=x>",
      currentVersion: "1.6.1",
      releaseUrl: "https://example.com",
    });

    expect(toasts()[0].querySelector("img")).toBeNull();
  });

  it("replaces the previous toast when a new check reports an update", () => {
    const message = {
      type: "pgmanage:update-available",
      version: "1.7",
      currentVersion: "1.6.1",
      releaseUrl: "https://example.com",
    };
    dispatchMessage(message);
    dispatchMessage(message);

    expect(toasts()).toHaveLength(1);
  });

  it("closes the toast on Not now", () => {
    dispatchMessage({
      type: "pgmanage:update-available",
      version: "1.7",
      currentVersion: "1.6.1",
      releaseUrl: "https://example.com",
    });

    clickButton("Not now");

    expect(toasts()).toHaveLength(0);
  });

  it("starts the download on Upgrade and shows the progress", () => {
    dispatchMessage({
      type: "pgmanage:update-available",
      version: "1.7",
      currentVersion: "1.6.1",
      releaseUrl: "https://example.com",
    });

    clickButton("Upgrade");
    dispatchMessage({ type: "pgmanage:update-progress", percent: 42 });

    expect(hostWindow.postMessage).toHaveBeenCalledWith(
      { type: "pgmanage:update-download" },
      "*",
    );
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0].textContent).toContain("42%");
  });

  it("asks the host to restart when there are no unsaved changes", () => {
    dispatchMessage({ type: "pgmanage:update-downloaded", version: "1.7" });

    clickButton("Restart now");

    expect(messageModalStore.showModal).not.toHaveBeenCalled();
    expect(hostWindow.postMessage).toHaveBeenCalledWith(
      { type: "pgmanage:update-restart" },
      "*",
    );
  });

  it("asks the user before a restart that discards unsaved changes", () => {
    tabsStore.hasAnyUnsavedChanges = true;
    dispatchMessage({ type: "pgmanage:update-downloaded", version: "1.7" });

    clickButton("Restart now");

    expect(hostWindow.postMessage).not.toHaveBeenCalledWith(
      { type: "pgmanage:update-restart" },
      "*",
    );
    messageModalStore.showModal.mock.calls[0][1]();
    expect(hostWindow.postMessage).toHaveBeenCalledWith(
      { type: "pgmanage:update-restart" },
      "*",
    );
  });

  it("closes the toast on Later", () => {
    dispatchMessage({ type: "pgmanage:update-downloaded", version: "1.7" });

    clickButton("Later");

    expect(toasts()).toHaveLength(0);
  });

  it("replaces the progress toast with an error toast when the upgrade fails", () => {
    dispatchMessage({
      type: "pgmanage:update-available",
      version: "1.7",
      currentVersion: "1.6.1",
      releaseUrl: "https://example.com",
    });
    clickButton("Upgrade");

    dispatchMessage({
      type: "pgmanage:update-error",
      message: "No permission to replace the file in /opt.",
    });

    expect(toasts()).toHaveLength(0);
    expect(showToast).toHaveBeenCalledWith(
      "error",
      "Upgrade failed. No permission to replace the file in /opt.",
    );
  });
});
