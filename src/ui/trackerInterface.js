import { animation_duration, chat } from "../../../../../../script.js";
import { dragElement } from "../../../../../../scripts/RossAscends-mods.js";
import { loadMovingUIState } from "../../../../../../scripts/power-user.js";
import { extensionSettings } from "../../index.js";
import { error, getPreviousNonSystemMessageIndex, getNextNonSystemMessageIndex, getLastNonSystemMessageIndex, debug } from "../../lib/utils.js";
import { generateTracker } from "../generation.js";
import { FIELD_INCLUDE_OPTIONS, getTracker, OUTPUT_FORMATS, saveTracker, saveTrackerRaw } from "../trackerDataHandler.js";
import { jsonToYAML, yamlToJSON } from "../../lib/ymlParser.js";
import { TrackerContentRenderer } from './components/trackerContentRenderer.js';
import { removeTrackerFromMessage } from "../tracker.js";
import { toggleExtension, trackerFormat } from "../settings/settings.js";
import { callGenericPopup, POPUP_TYPE } from "../../../../../popup.js";

export class TrackerInterface {
    constructor() {
        if (TrackerInterface.instance) {
            return TrackerInterface.instance;
        }
        TrackerInterface.instance = this;

        this.renderer = new TrackerContentRenderer();
        this.container = null;
        this.tracker = null;
        this.mesId = null;
        this.mode = 'view'; // 'view', 'edit' or 'raw'
        this.onSave = null; // Callback function when tracker is updated
    }

    /**
     * Initializes and displays the tracker interface.
     * @param {object} tracker - The tracker data object.
     * @param {function} onSave - Callback function to save the updated tracker.
     * @param {string} [template] - Optional custom template string.
     */
    init(tracker, mesId, onSave) {
        debug("Initializing Tracker Interface", {tracker, mesId, onSave});
        this.tracker = tracker;
        this.mesId = mesId;
        this.onSave = onSave;

        if (this.container) {
            this.switchMode('view');
        }
    }

    /**
     * Creates the UI elements for the interface using the zoomed_avatar_template.
     */
    createUI() {
        // Use the zoomed_avatar_template
        const template = $("#zoomed_avatar_template").html();
        const controlBarHtml = `<div class="panelControlBar flex-container">
            <div id="trackerEnhancedInterfaceheader" class="fa-solid fa-grip drag-grabber hoverglow"></div>
            <div id="trackerInterfaceClose" class="fa-solid fa-circle-xmark hoverglow dragClose"></div>
        </div>`;
        const editorHeader = `<div id="trackerInterfaceHeaderBar" class="flex-container alignItemsCenter">
            <div id="trackerInterfaceNav" class="tracker-nav">
                <i id="trackerInterfacePrev" class="fa-solid fa-chevron-left interactable" tabindex="0" title="Previous message"></i>
                <i id="trackerInterfaceNext" class="fa-solid fa-chevron-right interactable" tabindex="0" title="Next message"></i>
            </div>
            <div id="trackerInterfaceHeader">Tracker Enhanced</div>
            <div id="trackerInterfaceEnableToggle" class="tracker-enable-toggle interactable" tabindex="0" title="Enable/disable Tracker Enhanced globally">
                <i class="fa-solid fa-toggle-on"></i>
                <span class="tracker-enable-label">Enabled</span>
            </div>
        </div>`;
        const editorContainer = `<div id="trackerInterfaceContents" class="scrollY"></div>`;
        const editorFooter = `<div id="trackerInterfaceFooter">
            <button id="trackerInterfaceViewButton" class="menu_button menu_button_default interactable" tabindex="0">View</button>
            <button id="trackerInterfaceEditButton" class="menu_button menu_button_default interactable" tabindex="0">Edit</button>
            <button id="trackerInterfaceRawButton" class="menu_button menu_button_default interactable" tabindex="0" title="Edit the tracker as raw text">Raw</button>
            <button id="trackerInterfaceRegenerateTracker" class="menu_button menu_button_default interactable" tabindex="0">Regenerate</button>
            <select id="trackerInterfaceRegenOptions" class="tracker-regen-options">
                <option value="no-static">No Static Fields</option>
                <option value="all-fields">All Fields</option>
                <option value="static-only">Static Only</option>
            </select>
            <button id="trackerInterfaceDeleteButton" class="menu_button menu_button_default interactable" tabindex="0">Delete</button>
        </div>`;

        const newElement = $(template);
        newElement.attr("id", "trackerEnhancedInterface").removeClass("zoomed_avatar").addClass("draggable").empty();
        newElement.append(controlBarHtml).append(editorHeader).append(editorContainer).append(editorFooter);
        $("#movingDivs").append(newElement);

        // Load UI state and make draggable
        loadMovingUIState();
        newElement.css("display", "flex").fadeIn(animation_duration);
        dragElement(newElement);

        // Close button event
        $("#trackerInterfaceClose")
            .off("click")
            .on("click", () => {
                this.close();
            });

        // Store references
        this.container = newElement;
        this.editorHeader = newElement.find('#trackerInterfaceHeader');
        this.enableToggle = newElement.find('#trackerInterfaceEnableToggle');
        this.prevButton = newElement.find('#trackerInterfacePrev');
        this.nextButton = newElement.find('#trackerInterfaceNext');
        this.contentArea = newElement.find('#trackerInterfaceContents');
        this.viewButton = newElement.find('#trackerInterfaceViewButton');
        this.editButton = newElement.find('#trackerInterfaceEditButton');
        this.rawButton = newElement.find('#trackerInterfaceRawButton');
        this.regenerateButton = newElement.find('#trackerInterfaceRegenerateTracker');
        this.regenOptions = newElement.find('#trackerInterfaceRegenOptions');
        this.deleteButton = newElement.find('#trackerInterfaceDeleteButton');

        // Event handlers for buttons
        this.viewButton.on('click', () => this.switchMode('view'));
        this.editButton.on('click', () => this.switchMode('edit'));
        this.rawButton.on('click', () => this.switchMode('raw'));
        this.regenerateButton.on('click', () => this.regenerateTracker());
        this.deleteButton.on('click', () => this.removeTracker());

        // Previous/next message navigation
        this.prevButton.on('click', () => this.navigate(-1));
        this.nextButton.on('click', () => this.navigate(1));

        // Global enable/disable toggle (mirrors the settings checkbox)
        this.enableToggle.on('click', async () => {
            await toggleExtension(!extensionSettings.enabled);
            this.updateEnableToggle();
        });
        this.updateEnableToggle();
    }

    /**
     * Syncs the global enable/disable toggle in the header with the current setting.
     */
    updateEnableToggle() {
        if (!this.enableToggle) return;
        const enabled = Boolean(extensionSettings.enabled);
        this.enableToggle.toggleClass('toggleEnabled', enabled);
        this.enableToggle.find('i')
            .toggleClass('fa-toggle-on', enabled)
            .toggleClass('fa-toggle-off', !enabled);
        this.enableToggle.find('.tracker-enable-label').text(enabled ? 'Enabled' : 'Disabled');
    }

    /**
     * Loads the tracker for a given message into the interface, rebuilding the
     * tracker data and save handler for that message. Refreshes the view if the
     * interface is already open.
     * @param {number} mesId - The chat message index to load.
     * @returns {boolean} True if the message was loaded, false if the id was invalid.
     */
    loadMessage(mesId) {
        if (!Number.isInteger(mesId) || mesId < 0 || !chat[mesId]) return false;

        const mesTracker = chat[mesId]?.tracker || {};
        this.tracker = getTracker(mesTracker, extensionSettings.trackerDef, FIELD_INCLUDE_OPTIONS.ALL, true, OUTPUT_FORMATS.JSON);
        this.mesId = mesId;
        this.onSave = async (updatedTracker) => {
            debug("Saving Tracker", {updatedTracker, mesId});
            return await saveTracker(updatedTracker, extensionSettings.trackerDef, mesId, true);
        };

        if (this.container) {
            this.refreshContent(this.mode);
        }
        return true;
    }

    /**
     * Navigates the interface to the previous/next non-system message.
     * @param {number} direction - Negative to go to the previous message, positive for the next.
     */
    navigate(direction) {
        if (!Number.isInteger(this.mesId)) return;
        const targetMesId = direction < 0
            ? getPreviousNonSystemMessageIndex(this.mesId)
            : getNextNonSystemMessageIndex(this.mesId);
        if (targetMesId === -1) return;
        this.loadMessage(targetMesId);
    }

    /**
     * Enables/disables the navigation arrows based on whether an adjacent message exists.
     */
    updateNavButtons() {
        if (!this.prevButton) return;
        const hasPrev = Number.isInteger(this.mesId) && getPreviousNonSystemMessageIndex(this.mesId) !== -1;
        const hasNext = Number.isInteger(this.mesId) && getNextNonSystemMessageIndex(this.mesId) !== -1;
        this.prevButton.toggleClass('disabled', !hasPrev);
        this.nextButton.toggleClass('disabled', !hasNext);
    }

    /**
     * Updates the content area based on the current mode.
     */
    refreshContent(mode = 'view') {
        this.contentArea.empty();
        this.editorHeader.text('Tracker' + (this.mesId ? ` - Message ${this.mesId}` : ''));
        this.updateNavButtons();

        if (mode === 'view') {
            const contentElement = this.renderer.renderDefaultView(this.tracker);
            this.contentArea.append(contentElement);
        } else if (mode === 'edit') {
            const contentElement = this.renderer.renderEditorView(this.tracker, (updatedTracker) => {
                this.tracker = updatedTracker;
                if (this.onSave) {
                    this.onSave(this.tracker);
                }
            });
            this.contentArea.append(contentElement);
        } else if (mode === 'raw') {
            this.contentArea.append(this.renderRawEditor());
        }
    }

    /**
     * Serializes a tracker in the configured format (JSON or YAML) for the raw editor.
     * @param {object} tracker
     * @returns {string}
     */
    serializeRaw(tracker) {
        return extensionSettings.trackerFormat === trackerFormat.YAML
            ? jsonToYAML(tracker)
            : JSON.stringify(tracker, null, 2);
    }

    /**
     * Parses raw editor text in the configured format. Throws an Error with a readable message on
     * failure (shown under the editor by the renderer).
     * @param {string} text
     * @returns {object}
     */
    parseRaw(text) {
        const trimmed = String(text ?? "").trim();
        if (!trimmed) throw new Error("The editor is empty.");
        const parsed = extensionSettings.trackerFormat === trackerFormat.YAML ? yamlToJSON(trimmed) : JSON.parse(trimmed);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("The tracker must be a single object with named fields.");
        }
        return parsed;
    }

    /**
     * Builds the raw editor for the current tracker. Apply stores the document as typed (no merge with
     * the previous tracker; see saveTrackerRaw), so removed fields stay removed.
     * @returns {HTMLElement}
     */
    renderRawEditor() {
        const format = extensionSettings.trackerFormat === trackerFormat.YAML ? "YAML" : "JSON";
        return this.renderer.renderRawEditor({
            text: this.serializeRaw(this.tracker),
            format,
            onFormat: (text) => this.serializeRaw(this.parseRaw(text)),
            onApply: async (text) => {
                const parsed = this.parseRaw(text);
                const targetMesId = Number.isInteger(this.mesId) && this.mesId >= 0 && chat[this.mesId] ? this.mesId : null;
                if (targetMesId === null) throw new Error("No chat message is associated with this tracker yet. Send or select a message first.");
                this.tracker = saveTrackerRaw(parsed, extensionSettings.trackerDef, targetMesId);
                toastr.success("Tracker saved.");
                return this.serializeRaw(this.tracker);
            },
            onCancel: () => this.switchMode('view'),
        });
    }

    /**
     * Switches between 'view', 'edit' and 'raw' modes. The button for the active mode is hidden.
     * @param {string} mode - The mode to switch to.
     */
    switchMode(mode) {
        this.mode = mode;
        this.viewButton.toggle(mode !== 'view');
        this.editButton.toggle(mode !== 'edit');
        this.rawButton.toggle(mode !== 'raw');
        this.refreshContent(mode);
    }

    /**
     * Regenerates the tracker data based on selected options.
     */
    async regenerateTracker() {
        const option = this.regenOptions.val();
        let fieldIncludeOption;

        switch (option) {
            case 'all-fields':
                fieldIncludeOption = FIELD_INCLUDE_OPTIONS.ALL;
                break;
            case 'static-only':
                fieldIncludeOption = FIELD_INCLUDE_OPTIONS.STATIC;
                // Additional logic for static-only if needed
                break;
            default:
                fieldIncludeOption = FIELD_INCLUDE_OPTIONS.DYNAMIC;
        }

        // Show loading indicator
        this.contentArea.empty();
        const loadingIndicator = $('<div class="tracker-loading">Regenerating Tracker...</div>');
        this.contentArea.append(loadingIndicator);
        this.disableControls(true);

        const targetMesId = Number.isInteger(this.mesId) && this.mesId >= 0 ? this.mesId : null;
        const targetExists = targetMesId !== null && chat[targetMesId];

        if (!targetExists) {
            toastr.info('No chat message is associated with this tracker yet. Send or select a message before regenerating.');
            this.refreshContent(this.mode);
            this.disableControls(false);
            return;
        }

        try {
            // Post-state semantics: regenerate from context up to and including the target message.
            const newTracker = await generateTracker(targetMesId, fieldIncludeOption);
            if (!newTracker) {
                toastr.warning('Tracker generation returned no data. Try again after additional chat context.');
                this.refreshContent(this.mode);
                return;
            }

            let trackerUpdated = newTracker;

            if (this.onSave) {
                trackerUpdated = await this.onSave(newTracker);
            }
            this.tracker = trackerUpdated ?? newTracker;
            this.refreshContent(this.mode);
        } catch (e) {
            toastr.error('Regeneration failed. Please try again.');
            error('Regeneration error:', e);
            this.refreshContent(this.mode);
        } finally {
            this.disableControls(false);
        }
    }

    /**
     * Removes the tracker from the current message (after confirmation) and closes the interface.
     */
    async removeTracker() {
        const targetMesId = Number.isInteger(this.mesId) && this.mesId >= 0 ? this.mesId : null;
        if (targetMesId === null || !chat[targetMesId]) {
            toastr.info('No chat message is associated with this tracker.');
            return;
        }

        const confirmed = await callGenericPopup('Remove the tracker from this message?', POPUP_TYPE.CONFIRM);
        if (!confirmed) return;

        try {
            this.disableControls(true);
            await removeTrackerFromMessage(targetMesId);
            toastr.success('Tracker removed.');
            this.close();
        } catch (e) {
            toastr.error('Failed to remove the tracker. Please try again.');
            error('Tracker removal error:', e);
            this.disableControls(false);
        }
    }

    /**
     * Disables or enables the control buttons.
     * @param {boolean} disable - Whether to disable the controls.
     */
    disableControls(disable) {
        this.viewButton.prop('disabled', disable);
        this.editButton.prop('disabled', disable);
        this.rawButton.prop('disabled', disable);
        this.regenerateButton.prop('disabled', disable);
        this.regenOptions.prop('disabled', disable);
        this.deleteButton.prop('disabled', disable);
    }

    /**
     * Closes the tracker interface and cleans up.
     */
    close() {
        if (this.container) {
            this.container.fadeOut(animation_duration, () => {
                this.container.remove();
                this.container = null;
                TrackerInterface.instance = null;
            });
        }
    }

    /**
     * Shows the tracker interface.
     */
    show() {
        if (!this.container) {
            this.createUI();
            this.switchMode(this.mode);
        }

        this.container.show()
    }

    /**
     * Static method to initialize the tracker buttons in the UI.
     * This method adds the tracker buttons to the UI and sets up event handlers.
     */
    static initializeTrackerButtons() {
        const openTrackerInterface = (requestedMesId = null) => {
            // Default to the current (last) message rather than the last message that
            // happens to have a tracker, so opening the interface shows the tracker for
            // where the chat actually is — empty if none has been generated yet.
            let mesId = Number.isInteger(requestedMesId) && requestedMesId >= 0 ? requestedMesId : getLastNonSystemMessageIndex();

            if (!Number.isInteger(mesId) || mesId < 0 || !chat[mesId]) {
                toastr.info('No chat messages are available yet for tracker editing. Send a message first.');
                return;
            }

            const trackerInterface = new TrackerInterface();
            trackerInterface.loadMessage(mesId);
            trackerInterface.show();
        };

        // Add Tracker button to the extensions menu
        const trackerInterfaceButton = $(`
            <div class="extension_container interactable" id="tracker_ui_container" tabindex="0">
                <div id="tracker-ui-item" class="list-group-item flex-container flexGap5 interactable" title="Open Tracker Interface" tabindex="0">
                    <div class="extensionsMenuExtensionButton fa-solid fa-code"></div>
                    Tracker
                </div>
            </div>
        `);
        $("#extensionsMenu").append(trackerInterfaceButton);

        // Tracker UI button event
        $("#tracker-ui-item").on("click", () => openTrackerInterface());

        // Add tracker button to message template
        const showMessageTrackerButton = $(`
            <div title="Show Message Tracker" class="mes_button mes_tracker_button fa-solid fa-code interactable" tabindex="0"></div>
        `);
        $("#message_template .mes_buttons .extraMesButtons").prepend(showMessageTrackerButton);

        // Message tracker button event
        $(document).on("click", ".mes_tracker_button", function () {
            const messageBlock = $(this).closest(".mes");
            const mesId = Number(messageBlock.attr("mesid"));
            debug("Message Tracker Data", {mesId});
            openTrackerInterface(mesId);
        });
    }
}
