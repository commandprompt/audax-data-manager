import { useToast } from "vue-toast-notification";
import escape from "lodash/escape";
import { showToast } from "./notification_control";
import { messageModalStore, tabsStore } from "./stores/stores_initializer";

const CHECK_INTERVAL = 24 * 60 * 60 * 1000;

let hostWindow = null;
let checkTimer = null;
let updateToast = null;

function postToHost(type) {
  hostWindow.postMessage({ type }, "*");
}

function openUpdateToast(type, title, text, buttons = []) {
  updateToast?.dismiss();
  const buttonsHtml = buttons
    .map(
      ([action, label]) =>
        `<button class="btn v-toast__details fw-bold ms-2" data-update-action="${action}">${label}</button>`
    )
    .join("");
  updateToast = useToast().open({
    type,
    message: `<div class="v-toast__body p-0">
                <h3 class="fw-bold">${title}</h3>
                <p>${text}</p>
                <div class="text-end">${buttonsHtml}</div>
              </div>`,
    duration: 0,
    dismissible: false,
  });
}

function restart() {
  if (!tabsStore.hasAnyUnsavedChanges) {
    postToHost("pgmanage:update-restart");
    return;
  }
  messageModalStore.showModal(
    "You have unsaved changes in one or more tabs. Do you wish to discard all changes and restart?",
    () => postToHost("pgmanage:update-restart"),
    null
  );
}

document.addEventListener("click", (event) => {
  const action = event.target.closest?.("[data-update-action]")?.dataset.updateAction;

  if (action === "dismiss") {
    updateToast?.dismiss();
  } else if (action === "download") {
    postToHost("pgmanage:update-download");
    openUpdateToast(
      "info",
      "Downloading update",
      'Downloading Audax Data Manager... <span id="pgmanage-update-progress">0%</span>'
    );
  } else if (action === "restart") {
    restart();
  }
});

window.addEventListener("message", (event) => {
  const data = event.data || {};

  if (data.type === "pgmanage:desktop-host-ready") {
    hostWindow = event.source;
    postToHost("pgmanage:update-check");
    if (!checkTimer) {
      checkTimer = setInterval(() => postToHost("pgmanage:update-check"), CHECK_INTERVAL);
    }
  } else if (data.type === "pgmanage:update-available") {
    openUpdateToast(
      "info",
      "Update available",
      `Audax Data Manager ${escape(data.version)} is available (you have ${escape(data.currentVersion)}).
       <a target="_blank" href="${escape(data.releaseUrl)}">What's new</a>`,
      [["dismiss", "Not now"], ["download", "Upgrade"]]
    );
  } else if (data.type === "pgmanage:update-progress") {
    const progress = document.getElementById("pgmanage-update-progress");
    if (progress) progress.textContent = `${data.percent}%`;
  } else if (data.type === "pgmanage:update-downloaded") {
    openUpdateToast(
      "success",
      "Update ready",
      `Audax Data Manager ${escape(data.version)} is ready. Restart now to use it, or it starts the next time you open the app.`,
      [["dismiss", "Later"], ["restart", "Restart now"]]
    );
  } else if (data.type === "pgmanage:update-error") {
    updateToast?.dismiss();
    showToast("error", `Upgrade failed. ${data.message}`);
  }
});
