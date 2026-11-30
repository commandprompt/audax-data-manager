import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Splitpanes } from "splitpanes";
import QueryTab from "@src/components/QueryTab.vue";
import QueryEditor from "@src/components/QueryEditor.vue";
import QueryResultTabs from "@src/components/QueryResultTabs.vue";
import BlockSizeSelector from "@src/components/BlockSizeSelector.vue";
import CancelSQLButton from "@src/components/CancelSQLButton.vue";
import TabStatusIndicator from "@src/components/TabStatusIndicator.vue";
import { createRequest } from "@src/long_polling";
import { showToast } from "@src/notification_control";
import { emitter } from "@src/emitter";
import {
  queryModes,
  queryRequestCodes,
  tabStatusMap,
} from "@src/constants";
import {
  tabsStore,
  connectionsStore,
  commandsHistoryStore,
  fileManagerStore,
  messageModalStore,
} from "@src/stores/stores_initializer";

vi.mock("@src/long_polling", async (importOriginal) => ({
  ...(await importOriginal()),
  createRequest: vi.fn(),
}));

vi.mock("@src/notification_control", () => ({
  showToast: vi.fn(),
}));

let editor, results;

describe("QueryTab.vue", () => {
  let wrapper, workspace, queryTab;

  const mountTab = (props = {}) => {
    wrapper = mount(QueryTab, {
      props: {
        workspaceId: workspace.id,
        tabId: queryTab.id,
        databaseIndex: 1,
        databaseName: "app",
        dialect: "postgresql",
        initTabDatabaseId: 7,
        ...props,
      },
      shallow: true,
      global: { renderStubDefaultSlot: true },
    });

    Object.assign(wrapper.findComponent(QueryEditor).vm, {
      editor: { getSession: () => editor.session },
      getEditorContent(fullContent, onlySelected) {
        if (fullContent) return editor.value;
        if (onlySelected) return editor.selection;
        return editor.selection || editor.value;
      },
      getQueryOffset: () => editor.offset,
      focus: editor.focus,
    });
    Object.assign(wrapper.findComponent(QueryResultTabs).vm, results);
    return wrapper;
  };

  const button = (title) => wrapper.find(`button[title="${title}"]`);
  const isShown = (item) => item.element.style.display !== "none";
  const shownInfo = () =>
    wrapper
      .findAll("p")
      .filter(isShown)
      .map((info) => info.text())
      .join(" ");
  const typeInEditor = async (text) => {
    editor.value = text;
    wrapper.findComponent(QueryEditor).vm.$emit("editor-change", text);
    await nextTick();
  };
  const run = async (sql = "select 1") => {
    await typeInEditor(sql);
    await button("Run").trigger("click");
  };
  const sent = () => createRequest.mock.lastCall[1];
  const sentContext = () => createRequest.mock.lastCall[2];
  const respond = async (data = {}, { error = false } = {}) => {
    const context = sentContext();
    context.callback(
      {
        error,
        data: {
          last_block: true,
          data: [],
          con_status: tabStatusMap.IDLE,
          duration: "00:00:01",
          ...data,
        },
      },
      context
    );
    await nextTick();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    editor = {
      value: "",
      selection: "",
      offset: 0,
      focus: vi.fn(),
      session: { clearAnnotations: vi.fn(), setAnnotations: vi.fn() },
    };
    results = { renderResult: vi.fn(), focus: vi.fn() };

    tabsStore.$reset();
    connectionsStore.$reset();
    connectionsStore.connections = [{ id: 1, autocomplete: true }];
    workspace = tabsStore.addTab({ name: "Local" });
    queryTab = tabsStore.addTab({ parentId: workspace.id, name: "Query" });
    tabsStore.selectTab(workspace);
    tabsStore.selectTab(queryTab);
  });

  afterEach(() => {
    wrapper = undefined;
    [
      "copy_to_editor",
      "indent_sql",
      "find_replace",
      "cancel_query",
    ].forEach((name) => emitter.all.delete(`${queryTab.id}_${name}`));
    vi.clearAllMocks();
  });

  describe("running a query", () => {
    it("sends the whole editor content as a query", async () => {
      mountTab();
      editor.selection = "select 2";

      await run("select 1");

      expect(createRequest).toHaveBeenCalledWith(
        queryRequestCodes.Query,
        expect.objectContaining({
          sql_cmd: "select 1",
          sql_save: "select 1",
          mode: queryModes.DATA_OPERATION,
          cmd_type: null,
          autocommit: true,
          db_index: 1,
          database_name: "app",
          workspace_id: workspace.id,
          tab_id: queryTab.id,
          tab_db_id: 7,
          tab_title: "Query",
          block_size: 50,
          log_query: true,
        }),
        expect.anything()
      );
    });

    it("sends autocommit off when the user turns it off", async () => {
      mountTab();
      await wrapper.find('input[type="checkbox"]').setValue(false);

      await run();

      expect(sent().autocommit).toBe(false);
    });

    it("sends the block size the user chose", async () => {
      mountTab();
      wrapper.findComponent(BlockSizeSelector).vm.$emit("update:modelValue", 200);

      await run();

      expect(sent().block_size).toBe(200);
    });

    it("sends only the selected text with Run Selection", async () => {
      mountTab();
      await typeInEditor("select 1;\nselect 2;");
      editor.selection = "select 2;";

      await button("Run Selection").trigger("click");

      expect(sent().sql_cmd).toBe("select 2;");
    });

    it.each([
      ["run-selection", "select 2;"],
      ["run-selection-explain", "explain select 2;"],
      ["run-selection-explain-analyze", "explain (analyze, buffers) select 2;"],
    ])("runs the selected text from the editor menu (%s)", async (event, sql) => {
      mountTab();
      await typeInEditor("select 1;\nselect 2;");
      editor.selection = "select 2;";

      wrapper.findComponent(QueryEditor).vm.$emit(event);

      expect(sent().sql_cmd).toBe(sql);
    });

    it("asks for a query when the editor is empty", async () => {
      mountTab();

      await button("Run").trigger("click");

      expect(showToast).toHaveBeenCalledWith("info", "Please provide a string.");
      expect(createRequest).not.toHaveBeenCalled();
    });

    it("asks for a query when Run Selection is used without a selection", async () => {
      mountTab();
      await typeInEditor("select 1");

      await button("Run Selection").trigger("click");

      expect(showToast).toHaveBeenCalledWith("info", "Please provide a string.");
      expect(createRequest).not.toHaveBeenCalled();
    });

    it("locks the editor and the run buttons until the response comes", async () => {
      mountTab();

      await run();

      expect(wrapper.findComponent(QueryEditor).props("readOnly")).toBe(true);
      expect(button("Run").attributes("disabled")).toBeDefined();
      expect(button("Run Selection").attributes("disabled")).toBeDefined();

      await respond();

      expect(wrapper.findComponent(QueryEditor).props("readOnly")).toBe(false);
      expect(button("Run").attributes("disabled")).toBeUndefined();
    });

    it("shows that the query runs and then the status of the connection", async () => {
      mountTab();
      const status = () =>
        wrapper.findComponent(TabStatusIndicator).props("tabStatus");
      expect(status()).toBe(tabStatusMap.NOT_CONNECTED);

      await run();
      expect(status()).toBe(tabStatusMap.RUNNING);

      await respond({ con_status: tabStatusMap.IDLE });
      expect(status()).toBe(tabStatusMap.IDLE);
    });

    it("does not send a second query while one runs", async () => {
      mountTab();
      await run();

      emitter.emit(`${queryTab.id}_run_query`);

      expect(showToast).toHaveBeenCalledWith("info", "Tab with activity in progress.");
      expect(createRequest).toHaveBeenCalledOnce();
    });

    it("clears the error marks of the editor", async () => {
      mountTab();

      await run();

      expect(editor.session.clearAnnotations).toHaveBeenCalled();
    });

    it("shows the cancel button and the loading state after one second", async () => {
      mountTab();
      await run();
      const cancelButton = wrapper.findComponent(CancelSQLButton);

      expect(isShown(cancelButton)).toBe(false);

      vi.advanceTimersByTime(1000);
      await nextTick();

      expect(isShown(cancelButton)).toBe(true);
      expect(queryTab.metaData.isLoading).toBe(true);
    });

    it("does not show the loading state when the query ends within one second", async () => {
      mountTab();
      await run();
      await respond();

      vi.advanceTimersByTime(1000);
      await nextTick();

      expect(isShown(wrapper.findComponent(CancelSQLButton))).toBe(false);
      expect(queryTab.metaData.isLoading).toBe(false);
    });

    it("shows how long the query runs", async () => {
      mountTab();
      expect(shownInfo()).not.toContain("Start time:");

      await run();

      expect(shownInfo()).toContain("Start time:");
      expect(shownInfo()).not.toContain("Duration:");

      vi.advanceTimersByTime(2000);
      await nextTick();

      expect(shownInfo()).toContain("Duration: 00:00:02");
    });
  });

  describe("response", () => {
    it("shows the result and the duration", async () => {
      mountTab();
      await run();

      await respond({ data: [["1"]], duration: "00:00:03" });
      vi.advanceTimersByTime(2000);
      await nextTick();

      expect(results.renderResult).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ data: [["1"]] }),
        }),
        sentContext()
      );
      expect(shownInfo()).toContain("Duration: 00:00:03");
    });

    it("shows the number of affected rows", async () => {
      mountTab();
      await run("delete from users");

      await respond({ duration: "00:00:01", rows_affected: 3 });

      expect(shownInfo()).toContain("Duration: 00:00:01, 3 rows affected");
    });

    it("shows the rows of all blocks together", async () => {
      mountTab();
      await run();

      await respond({ data: [["1"]], last_block: false });
      expect(results.renderResult).not.toHaveBeenCalled();

      await respond({ data: [["2"]] });

      expect(results.renderResult.mock.lastCall[0].data.data).toEqual([
        ["1"],
        ["2"],
      ]);
    });

    it("keeps the result until the user comes back to the tab", async () => {
      mountTab();
      await run();
      tabsStore.selectTab(
        tabsStore.addTab({ parentId: workspace.id, name: "Other" })
      );

      await respond({ data: [["1"]] });

      expect(results.renderResult).not.toHaveBeenCalled();
      expect(queryTab.metaData.isReady).toBe(true);

      tabsStore.selectTab(queryTab);
      emitter.emit(`${queryTab.id}_check_query_status`);

      expect(results.renderResult).toHaveBeenCalledOnce();
      expect(queryTab.metaData.isReady).toBe(false);
      expect(editor.focus).toHaveBeenCalled();
    });

    it("only focuses the editor when no result waits for the tab", async () => {
      mountTab();

      emitter.emit(`${queryTab.id}_check_query_status`);

      expect(editor.focus).toHaveBeenCalled();
      expect(results.renderResult).not.toHaveBeenCalled();
    });

    it("marks the line of the error in the editor", async () => {
      mountTab();
      await run("select\nfrom");

      await respond(
        { message: "syntax error", position: { row: 2, col: 1 } },
        { error: true }
      );

      expect(editor.session.setAnnotations).toHaveBeenCalledWith([
        { row: 1, column: 1, text: "syntax error", type: "error" },
      ]);
    });

    it("marks the line of the error in the whole editor when a selection runs", async () => {
      mountTab();
      await typeInEditor("select 1;\n\nselect\nfrom");
      editor.selection = "select\nfrom";
      editor.offset = 2;
      await button("Run Selection").trigger("click");

      await respond(
        { message: "syntax error", position: { row: 2, col: 1 } },
        { error: true }
      );

      expect(editor.session.setAnnotations.mock.lastCall[0][0].row).toBe(3);
    });

    it("keeps the id that the server gives to the tab", async () => {
      mountTab({ initTabDatabaseId: null });
      await run();
      await respond({ inserted_id: 42 });

      await run("select 2");

      expect(queryTab.metaData.initTabDatabaseId).toBe(42);
      expect(sent().tab_db_id).toBe(42);
    });
  });

  describe("transaction", () => {
    it("shows Commit and Rollback while a transaction is open", async () => {
      mountTab();
      expect(isShown(button("Commit"))).toBe(false);
      expect(isShown(button("Rollback"))).toBe(false);

      await run("begin");
      await respond({ con_status: tabStatusMap.IDLE_IN_TRANSACTION });

      expect(isShown(button("Commit"))).toBe(true);
      expect(isShown(button("Rollback"))).toBe(true);
    });

    it.each([
      ["Commit", queryModes.COMMIT],
      ["Rollback", queryModes.ROLLBACK],
    ])("sends %s for the open transaction", async (title, mode) => {
      mountTab();
      await run("begin");
      await respond({ con_status: tabStatusMap.IDLE_IN_TRANSACTION_ABORTED });

      await button(title).trigger("click");

      expect(sent().mode).toBe(mode);
    });
  });

  describe("fetching more rows", () => {
    it("shows the fetch buttons when the result has more rows", async () => {
      mountTab();
      const fetchMore = button("Fetch More");
      expect(isShown(fetchMore)).toBe(false);

      wrapper.findComponent(QueryResultTabs).vm.$emit("show-fetch-buttons", true);
      await nextTick();

      expect(isShown(fetchMore)).toBe(true);
      expect(isShown(button("Fetch All"))).toBe(true);
    });

    it.each([
      ["Fetch More", queryModes.FETCH_MORE],
      ["Fetch All", queryModes.FETCH_ALL],
    ])("sends %s for the query", async (title, mode) => {
      mountTab();
      await run();
      await respond();

      await button(title).trigger("click");

      expect(sent()).toMatchObject({ sql_cmd: "select 1", mode });
    });
  });

  describe("cancelling a query", () => {
    it("gives the cancel button the running request", async () => {
      mountTab();

      await run();

      expect(queryTab.metaData.context).toStrictEqual(sentContext());
    });

    it("unlocks the editor and shows that the query is cancelled", async () => {
      mountTab();
      await run();

      wrapper.findComponent(CancelSQLButton).vm.$emit("cancelled");
      await nextTick();

      expect(wrapper.findComponent(QueryEditor).props("readOnly")).toBe(false);
      expect(wrapper.findComponent(TabStatusIndicator).props("tabStatus")).toBe(
        tabStatusMap.NOT_CONNECTED
      );
      expect(shownInfo()).toContain("Cancelled");
      expect(shownInfo()).not.toContain("Start time:");
    });

    it("hides the duration of a cancelled query", async () => {
      mountTab();
      await run();
      vi.advanceTimersByTime(2000);
      await nextTick();

      wrapper.findComponent(CancelSQLButton).vm.$emit("cancelled");
      await nextTick();

      expect(shownInfo()).not.toContain("Duration:");
    });

    it("ignores a response that comes after the query is cancelled", async () => {
      mountTab();
      await run();
      wrapper.findComponent(CancelSQLButton).vm.$emit("cancelled");

      await respond({ data: [["1"]] });

      expect(results.renderResult).not.toHaveBeenCalled();
    });

    it("cancels the query when the user does not give the password", async () => {
      const cancelQuery = vi.fn();
      emitter.on(`${queryTab.id}_cancel_query`, cancelQuery);
      mountTab();
      await run();

      sentContext().passwordFailCalback();

      expect(cancelQuery).toHaveBeenCalledOnce();
    });
  });

  describe("explain", () => {
    it("shows the explain buttons and the status only for PostgreSQL", () => {
      mountTab({ dialect: "mysql" });

      expect(button("Explain").exists()).toBe(false);
      expect(button("Explain Analyze").exists()).toBe(false);
      expect(wrapper.findComponent(TabStatusIndicator).exists()).toBe(false);
    });

    it("enables the explain buttons while the explain tab is open", async () => {
      mountTab();
      const results = wrapper.findComponent(QueryResultTabs);
      expect(button("Explain").attributes("disabled")).toBeDefined();

      results.vm.$emit("enable-explain-buttons");
      await nextTick();
      expect(button("Explain").attributes("disabled")).toBeUndefined();
      expect(button("Explain Analyze").attributes("disabled")).toBeUndefined();

      results.vm.$emit("enable-explain-buttons");
      await nextTick();
      expect(button("Explain").attributes("disabled")).toBeDefined();
    });

    it.each([
      ["Explain", "explain select 1"],
      ["Explain Analyze", "explain (analyze, buffers) select 1"],
    ])("%s sends the explain command of the query", async (title, sql) => {
      mountTab();
      wrapper.findComponent(QueryResultTabs).vm.$emit("enable-explain-buttons");
      await typeInEditor("select 1");

      await button(title).trigger("click");

      expect(sent()).toMatchObject({
        sql_cmd: sql,
        cmd_type: "explain",
        all_data: true,
        log_query: false,
      });
    });

    it.each([
      "EXPLAIN select 1",
      "explain analyze select 1",
      "EXPLAIN (costs off) select 1",
    ])("replaces the explain options that the query has (%s)", async (query) => {
      mountTab();
      await typeInEditor(query);

      emitter.emit(`${queryTab.id}_run_explain`);

      expect(sent().sql_cmd).toBe("explain select 1");
    });

    it("explains only the selected text", async () => {
      mountTab();
      await typeInEditor("select 1;\nselect 2;");
      editor.selection = "select 2;";

      emitter.emit(`${queryTab.id}_run_explain_analyze`);

      expect(sent().sql_cmd).toBe("explain (analyze, buffers) select 2;");
    });

    it("asks for a query when there is nothing to explain", async () => {
      mountTab();
      await typeInEditor("   ");

      emitter.emit(`${queryTab.id}_run_explain`);

      expect(showToast).toHaveBeenCalledWith("info", "Please provide a string.");
      expect(createRequest).not.toHaveBeenCalled();
    });

    it("runs explain when the explain tab asks for it", async () => {
      mountTab();
      await typeInEditor("select 1");

      wrapper.findComponent(QueryResultTabs).vm.$emit("run-explain");

      expect(sent().sql_cmd).toBe("explain select 1");
    });

    it("runs a PostgreSQL query that starts with EXPLAIN as explain", async () => {
      mountTab();

      await run("EXPLAIN select 1");

      expect(sent()).toMatchObject({
        sql_cmd: "EXPLAIN select 1",
        cmd_type: "explain",
        log_query: false,
      });
    });

    it("runs an EXPLAIN query of other databases as a normal query", async () => {
      mountTab({ dialect: "mysql" });

      await run("EXPLAIN select 1");

      expect(sent().cmd_type).toBeNull();
    });
  });

  describe("export", () => {
    const chooseExportType = (type) =>
      wrapper
        .findAll("select")
        .find((select) => select.text().includes("XLSX"))
        .setValue(type);

    it("exports the last query in the chosen format", async () => {
      mountTab();
      await run("select 1");
      await respond();
      await typeInEditor("select 2");
      await chooseExportType("xlsx");

      await button("Export Data").trigger("click");

      expect(sent()).toMatchObject({
        sql_cmd: "select 1",
        cmd_type: "export_xlsx",
        all_data: true,
      });
      expect(sentContext().clear_data).toBe(true);
    });

    it("exports the editor content without explain when no query ran", async () => {
      mountTab();
      await typeInEditor("explain analyze select 1");

      await button("Export Data").trigger("click");

      expect(sent()).toMatchObject({
        sql_cmd: "select 1",
        cmd_type: "export_csv",
      });
    });
  });

  describe("unsaved changes", () => {
    it("marks the tab as changed when the editor has a query that did not run", async () => {
      mountTab();

      await typeInEditor("select 1");

      expect(queryTab.metaData.hasUnsavedChanges).toBe(true);
    });

    it("marks the tab as not changed after the query in the editor ran", async () => {
      mountTab();
      await run("select 1");
      await respond();
      await nextTick();

      expect(queryTab.metaData.hasUnsavedChanges).toBe(false);
    });

    it("marks the tab as not changed after the query in the editor is explained", async () => {
      mountTab();
      await typeInEditor("select 1");
      emitter.emit(`${queryTab.id}_run_explain`);
      await respond();
      await nextTick();

      expect(queryTab.metaData.hasUnsavedChanges).toBe(false);
    });

    it("marks the tab as changed while a transaction is open", async () => {
      mountTab();
      await run("begin");
      await respond({ con_status: tabStatusMap.IDLE_IN_TRANSACTION });
      await nextTick();

      expect(queryTab.metaData.hasUnsavedChanges).toBe(true);
    });

    it("does not mark a tab opened with a query as changed", async () => {
      mountTab({ initialQuery: "select * from users" });

      await typeInEditor("select * from users");

      expect(queryTab.metaData.hasUnsavedChanges).toBeFalsy();
    });
  });

  describe("editor tools", () => {
    it("puts the initial query in the editor", () => {
      const copyToEditor = vi.fn();
      emitter.on(`${queryTab.id}_copy_to_editor`, copyToEditor);

      mountTab({ initialQuery: "select * from users" });

      expect(copyToEditor).toHaveBeenCalledWith("select * from users");
    });

    it.each([
      ["Indent SQL", "indent_sql"],
      ["Find/Replace", "find_replace"],
    ])("%s asks the editor to do it", async (title, event) => {
      const handler = vi.fn();
      emitter.on(`${queryTab.id}_${event}`, handler);
      mountTab();

      await button(title).trigger("click");

      expect(handler).toHaveBeenCalledOnce();
    });

    it("opens the command history of the tab", async () => {
      const showModal = vi
        .spyOn(commandsHistoryStore, "showModal")
        .mockImplementation(() => {});
      mountTab();

      await button("Command History").trigger("click");

      expect(showModal).toHaveBeenCalledWith(queryTab.id, 1, "Query");
    });
  });

  describe("files", () => {
    it("opens the file manager when the editor is empty", async () => {
      const showFileManager = vi
        .spyOn(fileManagerStore, "showModal")
        .mockImplementation(() => {});
      mountTab();

      await button("Load from File").trigger("click");

      expect(showFileManager).toHaveBeenCalledWith(true, expect.any(Function));
    });

    it("asks before it replaces the editor content with a file", async () => {
      const showFileManager = vi
        .spyOn(fileManagerStore, "showModal")
        .mockImplementation(() => {});
      const confirm = vi
        .spyOn(messageModalStore, "showModal")
        .mockImplementation(() => {});
      mountTab();
      await typeInEditor("select 1");

      await button("Load from File").trigger("click");

      expect(confirm).toHaveBeenCalledWith(
        "Are you sure you wish to discard the current changes?",
        expect.any(Function),
        null
      );
      expect(showFileManager).not.toHaveBeenCalled();

      confirm.mock.lastCall[1]();

      expect(showFileManager).toHaveBeenCalledWith(true, expect.any(Function));
    });

    it("lets the user save only when the editor has text", async () => {
      mountTab();
      expect(button("Save to File").attributes("disabled")).toBeDefined();

      await typeInEditor("select 1");

      expect(button("Save to File").attributes("disabled")).toBeUndefined();
    });

    it("saves the editor content with the save dialog of the browser", async () => {
      const writable = { write: vi.fn(), close: vi.fn() };
      const showSaveFilePicker = vi.fn().mockResolvedValue({
        createWritable: async () => writable,
      });
      vi.stubGlobal("showSaveFilePicker", showSaveFilePicker);
      mountTab();
      await typeInEditor("select 1");

      await button("Save to File").trigger("click");
      await flushPromises();

      expect(showSaveFilePicker.mock.lastCall[0].suggestedName).toMatch(
        /^pgmanage-query-\d+\.sql$/
      );
      const [file] = writable.write.mock.lastCall;
      expect(await file.text()).toBe("select 1");
      expect(writable.close).toHaveBeenCalled();
    });

    it("does nothing when the user closes the save dialog", async () => {
      vi.stubGlobal(
        "showSaveFilePicker",
        vi.fn().mockRejectedValue(new DOMException("Aborted", "AbortError"))
      );
      vi.spyOn(console, "log").mockImplementation(() => {});
      const download = vi.spyOn(HTMLAnchorElement.prototype, "click");
      mountTab();
      await typeInEditor("select 1");

      await button("Save to File").trigger("click");
      await flushPromises();

      expect(download).not.toHaveBeenCalled();
    });

    it("downloads the editor content when the browser has no save dialog", async () => {
      vi.stubGlobal("showSaveFilePicker", undefined);
      vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:query");
      const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
      let link;
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
        function () {
          link = this;
        }
      );
      mountTab();
      await typeInEditor("select 1");

      await button("Save to File").trigger("click");
      await flushPromises();

      expect(link.download).toMatch(/^pgmanage-query-\d+\.sql$/);
      expect(link.href).toBe("blob:query");
      expect(await URL.createObjectURL.mock.lastCall[0].text()).toBe("select 1");

      vi.advanceTimersByTime(60000);
      expect(revoke).toHaveBeenCalledWith("blob:query");
    });

    it("saves a file that was opened with its own name", async () => {
      const showSaveFilePicker = vi.fn().mockResolvedValue({
        createWritable: async () => ({ write: vi.fn(), close: vi.fn() }),
      });
      vi.stubGlobal("showSaveFilePicker", showSaveFilePicker);
      queryTab.name = "report.sql";
      queryTab.metaData.editingFile = true;
      mountTab();
      await typeInEditor("select 1");

      await button("Save to File").trigger("click");
      await flushPromises();

      expect(showSaveFilePicker.mock.lastCall[0].suggestedName).toBe("report.sql");
    });
  });

  it("asks the result to resize after the panes are resized", async () => {
    mountTab();
    const resultTabs = wrapper.findComponent(QueryResultTabs);

    wrapper.findComponent(Splitpanes).vm.$emit("resized");
    await nextTick();
    expect(resultTabs.props("resizeDiv")).toBe(true);

    resultTabs.vm.$emit("resized");
    await nextTick();
    expect(resultTabs.props("resizeDiv")).toBe(false);
  });

  describe("events", () => {
    it("runs the query that comes with the event", async () => {
      const copyToEditor = vi.fn((sql) => {
        editor.value = sql;
      });
      emitter.on(`${queryTab.id}_copy_to_editor`, copyToEditor);
      mountTab();

      emitter.emit(`${queryTab.id}_run_query`, "select 42");

      expect(copyToEditor).toHaveBeenCalledWith("select 42");
      expect(sent().sql_cmd).toBe("select 42");
    });

    it("runs the selected text", async () => {
      mountTab();
      await typeInEditor("select 1;\nselect 2;");
      editor.selection = "select 2;";

      emitter.emit(`${queryTab.id}_run_selection`);

      expect(sent().sql_cmd).toBe("select 2;");
    });

    it("focuses and highlights the editor", () => {
      mountTab();

      emitter.emit(`${queryTab.id}_focus`);

      expect(editor.focus).toHaveBeenCalled();
      expect(
        wrapper.findComponent(QueryEditor).classes()
      ).toContain("focus-highlight");
    });

    it("focuses and highlights the result", () => {
      mountTab();

      emitter.emit(`${queryTab.id}_focus_secondary`);

      expect(results.focus).toHaveBeenCalled();
      expect(
        wrapper.findComponent(QueryResultTabs).classes()
      ).toContain("focus-highlight");
    });

    it("stops listening to the events of the tab after it is closed", () => {
      mountTab();

      wrapper.unmount();
      wrapper = undefined;

      [
        "check_query_status",
        "run_query",
        "run_selection",
        "run_explain",
        "run_explain_analyze",
        "focus",
        "focus_secondary",
      ].forEach((name) => {
        expect(emitter.all.get(`${queryTab.id}_${name}`)).toBeUndefined();
      });
    });
  });
});
