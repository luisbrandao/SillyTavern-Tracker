import { generateRaw, chat, characters, this_chid, getCharacterCardFields, name1 } from "../../../../../script.js";
import { getContext } from '../../../../../scripts/extensions.js';

import { groups, selected_group } from "../../../../../scripts/group-chats.js";
import { log, warn, debug, error, unescapeJsonString, getLastMessageWithTracker } from "../lib/utils.js";
import { yamlToJSON } from "../lib/ymlParser.js";
import { extensionSettings } from "../index.js";
import { generationModes } from "./settings/settings.js";
import { FIELD_INCLUDE_OPTIONS, getDefaultTracker, getExampleTrackers as getExampleTrackersFromDef, getTracker, getTrackerPrompt, OUTPUT_FORMATS, trackerExists, updateTracker } from "./trackerDataHandler.js";
import { trackerFormat } from "./settings/defaultSettings.js";
import { createTrackerAbortController, releaseTrackerAbortController } from "./stopControl.js";

// #region Utility Functions

/**
 * Gets the profile ID for a given profile name.
 * @param {string} profileName - The profile name.
 * @returns {string|null} The profile ID or null if not found.
 */
function getProfileIdByName(profileName) {
	const ctx = getContext();
	const connectionManager = ctx.extensionSettings.connectionManager;
	
	if (profileName === "current") {
		return connectionManager.selectedProfile;
	}
	
	const profile = connectionManager.profiles.find(p => p.name === profileName);
	return profile ? profile.id : null;
}

/**
 * Resolves the maximum output tokens configured by a completion preset.
 *
 * The chat-completion request path (ChatCompletionService.presetToGeneratePayload) merges the
 * caller's payload over the preset, so the `max_tokens` we pass to sendRequest overrides the
 * preset's own value. Passing a hardcoded default therefore silently caps the response (the
 * 1000-token cut-off). To honour the preset we read its max-tokens field and pass that explicitly.
 * @param {object} ctx - SillyTavern context.
 * @param {object} profile - The connection profile (its mode decides the preset manager type).
 * @param {string} presetName - The completion preset name to look up.
 * @returns {number|null} The preset's max output tokens, or null if it can't be determined.
 */
function resolvePresetMaxTokens(ctx, profile, presetName) {
	if (!presetName) return null;
	try {
		const isChatCompletion = profile?.mode === "cc";
		const presetManager = ctx.getPresetManager(isChatCompletion ? "openai" : "textgenerationwebui");
		const preset = presetManager?.getCompletionPresetByName(presetName);
		if (!preset) return null;
		// Chat completion presets store the response cap in `openai_max_tokens`; text completion in `genamt`.
		const max = isChatCompletion ? preset.openai_max_tokens : preset.genamt;
		return typeof max === "number" && max > 0 ? max : null;
	} catch (e) {
		warn(`[Tracker Enhanced] Could not resolve max tokens from preset "${presetName}":`, e?.message);
		return null;
	}
}

/**
 * Replaces `{{key}}` placeholders in a template string with provided values.
 * @param {string} template - The template string containing placeholders.
 * @param {Object} vars - An object of key-value pairs to replace in the template.
 * @returns {string} The processed template with all placeholders replaced.
 */
function formatTemplate(template, vars) {
	let result = template;
	for (const [key, value] of Object.entries(vars)) {
		const regex = new RegExp(`{{${key}}}`, "g");
		result = result.replace(regex, value != null ? value : "");
	}
	return result;
}

/**
 * Handles conditional sections like `{{#if tracker}}...{{/if}}`.
 * If condition is true, keeps the content inside. Otherwise, removes it.
 * @param {string} template - The template with conditional blocks.
 * @param {string} sectionName - The name used after `#if`.
 * @param {boolean} condition - Whether to keep the content.
 * @param {string} content - The content to insert if condition is true.
 * @returns {string} The processed template.
 */
function conditionalSection(template, sectionName, condition, content) {
	const sectionRegex = new RegExp(`{{#if ${sectionName}}}([\\s\\S]*?){{\\/if}}`, "g");
	if (condition) {
		return template.replace(sectionRegex, content);
	} else {
		return template.replace(sectionRegex, "");
	}
}

// #endregion

/**
 * Sends a generation request using an independent connection profile.
 * @param {string|Array<{role: string, content: string}>} prompt - Either a flat prompt (sent as one user
 *   message) or a structured list of chat messages. ST's ConnectionManagerRequestService passes the list
 *   through for chat completion and renders it with the profile's instruct template for text completion.
 * @param {number|null} maxTokens - Maximum tokens to generate.
 * @param {AbortSignal|null} signal - Aborted when the user presses stop; the request is cancelled and the call rejects.
 * @returns {Promise<string>} The generated response.
 */
async function sendIndependentGenerationRequest(prompt, maxTokens = null, signal = null) {
	// "current" means "use the connection profile's own preset". Any other value is a specific
	// completion preset the user picked in the extension's "Dedicated Completion Preset" dropdown.
	const usePreset = extensionSettings.selectedCompletionPreset && extensionSettings.selectedCompletionPreset !== "current";
	const messages = Array.isArray(prompt) ? prompt : [{ role: "user", content: String(prompt ?? "") }];

	// Restoration state for the temporary preset override (see below).
	let overriddenProfile = null;
	let originalPreset;

	try {
		signal?.throwIfAborted();
		log(`[Tracker Enhanced] 🚀 sendIndependentGenerationRequest called`);
		
		const ctx = getContext();
		const profileId = getProfileIdByName(extensionSettings.selectedProfile);
		
		log(`[Tracker Enhanced] Selected profile: ${extensionSettings.selectedProfile}`);
		log(`[Tracker Enhanced] Profile ID: ${profileId}`);
		
		if (!profileId) {
			error(`[Tracker Enhanced] ❌ Profile not found: ${extensionSettings.selectedProfile}`);
			throw new Error(`Profile not found: ${extensionSettings.selectedProfile}`);
		}
		
		// Always use independent connection - even for "current" profile
		log(`[Tracker Enhanced] 🔒 Using INDEPENDENT connection with profile: ${extensionSettings.selectedProfile} (ID: ${profileId})`);
		log(`[Tracker Enhanced] This request will NOT interfere with SillyTavern's main connection`);
		
		// Check if ConnectionManagerRequestService is available
		if (!ctx.ConnectionManagerRequestService) {
			error(`[Tracker Enhanced] ❌ ConnectionManagerRequestService not available in context`);
			error(`[Tracker Enhanced] Available context methods:`, Object.keys(ctx).filter(k => k.includes('Connection') || k.includes('generate')));
			throw new Error('ConnectionManagerRequestService not available');
		}
		
		log(`[Tracker Enhanced] ✅ ConnectionManagerRequestService is available`);

		// Fetch the live profile so we can (a) override its preset for this request and
		// (b) read the effective preset's max tokens below.
		const profile = ctx.ConnectionManagerRequestService.getProfile(profileId);

		// ConnectionManagerRequestService.sendRequest always derives the completion preset from the
		// connection profile itself (presetName: profile.preset) and offers no parameter to pass an
		// arbitrary preset. To honour the "Dedicated Completion Preset" selection we temporarily point
		// the live profile at the chosen preset for this single request, then restore it in `finally`.
		// When the selection is "current" we leave the profile's own preset untouched.
		if (usePreset) {
			overriddenProfile = profile;
			originalPreset = profile.preset;
			profile.preset = extensionSettings.selectedCompletionPreset;
			log(`[Tracker Enhanced] 🎯 Overriding completion preset for this request: "${extensionSettings.selectedCompletionPreset}" (profile default was "${originalPreset}")`);
		} else {
			log(`[Tracker Enhanced] 🎯 Using connection profile's default completion preset`);
		}

		// Resolve max output tokens. Prefer the explicit Response Length override; otherwise use the
		// effective preset's own max tokens so the response isn't truncated. A hardcoded default here
		// would override the preset on the chat-completion path and silently cap output.
		const effectivePresetName = usePreset ? extensionSettings.selectedCompletionPreset : profile.preset;
		let effectiveMaxTokens = maxTokens || resolvePresetMaxTokens(ctx, profile, effectivePresetName);
		if (!effectiveMaxTokens) {
			effectiveMaxTokens = 1000;
			warn(`[Tracker Enhanced] ⚠️ Could not determine max tokens from preset "${effectivePresetName}"; falling back to ${effectiveMaxTokens}. Set a Response Length override or verify the preset.`);
		}

		log(`[Tracker Enhanced] 📤 About to call ctx.ConnectionManagerRequestService.sendRequest`);
		log(`[Tracker Enhanced] Parameters:`, { 
			profileId, 
			promptLength: messages.reduce((n, m) => n + (m.content?.length || 0), 0), 
			maxTokens: effectiveMaxTokens,
			selectedCompletionPreset: extensionSettings.selectedCompletionPreset
		});
		
		// Use ConnectionManagerRequestService from context. includePreset is always true so a preset
		// is sent in both modes (the profile's own preset, or our temporary override above).
		const response = await ctx.ConnectionManagerRequestService.sendRequest(
			profileId,
			messages,
			effectiveMaxTokens,
			{
				extractData: true,
				includePreset: true,
				signal,
			}
		);
		// In case the service swallowed the abort and returned a partial or empty result.
		signal?.throwIfAborted();
		
		log(`[Tracker Enhanced] 📥 Raw response from ConnectionManagerRequestService:`, response);
		log(`[Tracker Enhanced] ✅ Independent connection request successful. Response length: ${response?.content?.length || 0} characters`);
		
		if (!response || !response.content) {
			error(`[Tracker Enhanced] ❌ Invalid response from ConnectionManagerRequestService:`, response);
			throw new Error('Invalid response from ConnectionManagerRequestService');
		}
		
		return response.content;
		
	} catch (err) {
		// Stop button: not a failure, nothing to report.
		if (signal?.aborted) throw err;
		error(`[Tracker Enhanced] ❌ Failed to send independent generation request:`, err);
		error(`[Tracker Enhanced] ❌ Error details:`, err.message);
		error(`[Tracker Enhanced] ❌ Stack trace:`, err.stack);
		
		// Re-throw to be handled by calling function
		throw err;
	} finally {
		// Always restore the profile's original preset, even on error, so we never leave the
		// connection profile mutated for the rest of SillyTavern.
		if (overriddenProfile) {
			overriddenProfile.preset = originalPreset;
		}
	}
}

/**
 * Generates a new tracker for a given message number.
 * @param {number} mesNum - The message number.
 * @param {string} includedFields - Which fields to include in the tracker.
 * @returns {object|null} The new tracker object or null if failed.
 */
export async function generateTracker(mesNum, includedFields = FIELD_INCLUDE_OPTIONS.DYNAMIC) {
	if (mesNum == null || mesNum < 0 || !chat[mesNum] || chat[mesNum].extra?.isSmallSys) return null;

	log(`[Tracker Enhanced] 🚀 Starting tracker generation for message ${mesNum} using INDEPENDENT connection`);
	debug(`[Tracker Enhanced] Selected profile: ${extensionSettings.selectedProfile}, Selected preset: ${extensionSettings.selectedCompletionPreset}`);

	// Aborted by the stop button through GENERATION_STOPPED (src/stopControl.js).
	const controller = createTrackerAbortController();
	const signal = controller.signal;

	try {
		signal.throwIfAborted();
		let tracker;

		if (extensionSettings.generationMode == generationModes.TWO_STAGE) {
			log(`[Tracker Enhanced] Using TWO-STAGE generation mode with independent connection`);
			tracker = await generateTwoStageTracker(mesNum, includedFields, signal);
		} else {
			log(`[Tracker Enhanced] Using SINGLE-STAGE generation mode with independent connection`);
			tracker = await generateSingleStageTracker(mesNum, includedFields, null, signal);
		}

		if (!tracker) return null;

		// Merge base for the fields the agent was NOT asked about (static ones in the default DYNAMIC
		// run, dynamic ones in a "Static Only" regeneration). The message's own tracker wins when it
		// already has one: an explicit or stale-swipe regeneration must keep its untouched fields. The
		// redo path deletes the target's tracker before regenerating, so a swipe's replaced text never
		// leaks in this way. Otherwise fall back to the last tracker strictly before `mesNum`.
		const ownTracker = chat[mesNum]?.tracker;
		const lastMesWithTrackerIndex = getLastMessageWithTracker(mesNum - 1);
		const lastMesWithTracker = lastMesWithTrackerIndex !== null ? chat[lastMesWithTrackerIndex] : null;
		let lastTracker = trackerExists(ownTracker, extensionSettings.trackerDef)
			? ownTracker
			: lastMesWithTracker ? lastMesWithTracker.tracker : getDefaultTracker(extensionSettings.trackerDef, FIELD_INCLUDE_OPTIONS.ALL, OUTPUT_FORMATS.JSON);
		// 4th param is includeUnmatchedFields (boolean) — this used to pass FIELD_INCLUDE_OPTIONS.ALL,
		// which only worked because the string "all" is truthy.
		const result = updateTracker(lastTracker, tracker, extensionSettings.trackerDef, true, OUTPUT_FORMATS.JSON, true);
		
		log(`[Tracker Enhanced] ✅ Tracker generation completed successfully using independent connection`);
		return result;
	} catch (e) {
		if (signal.aborted) {
			log("Tracker generation cancelled by the stop button", { mesNum });
			return null;
		}
		error(`[Tracker Enhanced] ❌ Failed to generate tracker using independent connection:`, e);
		toastr.error("Failed to generate tracker. Make sure your selected connection profile and completion preset are valid and working");
		return null;
	} finally {
		releaseTrackerAbortController(controller);
	}
}

/**
 * Handles the single-stage generation mode: one structured request to the tracker agent.
 * @param {number} mesNum - The message the tracker is generated for (post-state).
 * @param {string} includedFields
 * @param {string|null} firstStageMessage - Two-stage only: the changes list from stage one.
 * @param {AbortSignal|null} signal
 */
async function generateSingleStageTracker(mesNum, includedFields, firstStageMessage = null, signal = null) {
	const messages = await buildTrackerAgentMessages({
		mesNum,
		includedFields,
		firstStageMessage,
		systemTemplate: extensionSettings.generateSystemPrompt,
		contextTemplate: extensionSettings.generateContextTemplate,
		requestTemplate: extensionSettings.generateRequestPrompt,
		recentMessagesTemplate: extensionSettings.generateRecentMessagesTemplate,
	});
	const responseLength = extensionSettings.responseLength > 0 ? extensionSettings.responseLength : null;

	log("Generating tracker with messages:", { messages, responseLength, mesNum });
	const tracker = await sendGenerateTrackerRequest(messages, responseLength, signal);
	log(`[Tracker Enhanced] 🎯 SINGLE-STAGE: sendGenerateTrackerRequest returned:`, tracker);
	return tracker;
}

/**
 * Handles the two-stage generation mode.
 * Stage one lists what changed in the latest message; stage two is the single-stage generator fed
 * with that list as {{firstStageMessage}}, applying only the listed changes.
 * @param {number} mesNum
 * @param {string} includedFields
 * @param {AbortSignal|null} signal
 */
async function generateTwoStageTracker(mesNum, includedFields, signal = null) {
	const responseLength = extensionSettings.responseLength > 0 ? extensionSettings.responseLength : null;

	log(`[Tracker Enhanced] 📝 Stage 1/2: Message summarization using independent connection`);
	const stageOne = await buildTrackerAgentMessages({
		mesNum,
		includedFields,
		systemTemplate: extensionSettings.messageSummarizationSystemPrompt,
		contextTemplate: extensionSettings.messageSummarizationContextTemplate,
		requestTemplate: extensionSettings.messageSummarizationRequestPrompt,
		recentMessagesTemplate: extensionSettings.messageSummarizationRecentMessagesTemplate,
	});
	const message = await sendIndependentGenerationRequest(stageOne, responseLength, signal);
	debug("Message Summarized:", { message });

	log(`[Tracker Enhanced] 🎯 Stage 2/2: Tracker generation using independent connection`);
	return await generateSingleStageTracker(mesNum, includedFields, message, signal);
}

/**
 * Parses the tracker agent's reply: unescapes JSON, pulls the <tracker> block, parses per format.
 * @param {string} text - Raw model output.
 * @returns {object|null} The parsed tracker, or null (with an error toast) when it cannot be parsed.
 */
function parseTrackerResponse(text) {
	try {
		let raw = String(text ?? "");
		if (extensionSettings.trackerFormat == trackerFormat.JSON) raw = unescapeJsonString(raw);
		const match = raw.match(/<(?:tracker|Tracker)>([\s\S]*?)<\/(?:tracker|Tracker)>/);
		const body = match ? match[1].trim() : null;
		// yamlToJSON returns the parsed object (and throws on non-string/garbage input).
		return extensionSettings.trackerFormat == trackerFormat.YAML ? yamlToJSON(body) : JSON.parse(body);
	} catch (e) {
		error(`[Tracker Enhanced] ❌ Failed to parse tracker from model output:`, text, e);
		toastr.error("Failed to parse the generated tracker. Make sure your token count is not low or set the response length override.");
		return null;
	}
}

/**
 * Sends the structured tracker-agent request and parses the tracker from the reply.
 * @param {Array<{role: string, content: string}>} messages
 * @param {number|null} responseLength
 * @param {AbortSignal|null} signal
 */
async function sendGenerateTrackerRequest(messages, responseLength, signal = null) {
	log(`[Tracker Enhanced] 📤 Sending tracker generation request via independent connection`);
	try {
		const text = await sendIndependentGenerationRequest(messages, responseLength, signal);
		log("Generated tracker:", { tracker: text });
		return parseTrackerResponse(text);
	} catch (err) {
		// Stop button: do not retry the cancelled request on the main connection.
		if (signal?.aborted) throw err;
		error(`[Tracker Enhanced] ❌ sendIndependentGenerationRequest failed, falling back to generateRaw:`, err);
		// Fallback to the main connection. generateRaw takes a flat prompt, so the turns are joined.
		const flat = messages.map((m) => m.content).join("\n\n");
		const text = await generateRaw(flat, null, false, false, '', responseLength);
		return parseTrackerResponse(text);
	}
}

// #region Tracker Prompt Functions

/**
 * Control tokens and HTML comments that legacy context templates carried over from the
 * text-completion era (hard-coded Llama 3 headers, "<!-- Start of Context -->" markers). With
 * structured messages the backend's own chat template supplies the real tokens, and as literal text
 * these are noise at best and a fake "system" header inside a user turn at worst.
 */
const LEGACY_TEMPLATE_NOISE = /<\|begin_of_text\|>|<\|start_header_id\|>\s*\w+\s*<\|end_header_id\|>|<\|eot_id\|>|<\|end_of_text\|>|<\|im_start\|>\w*|<\|im_end\|>|<!--\s*(?:Start|End) of [^>]*-->/g;

/**
 * Cleans a rendered prompt piece: strips legacy template noise, removes the hollow
 * "### Current Tracker <tracker></tracker>" block legacy templates render now that the current
 * tracker travels as the assistant turn, and collapses blank lines.
 * @param {string} text
 * @returns {string}
 */
function cleanPromptPiece(text) {
	return String(text ?? "")
		.replace(LEGACY_TEMPLATE_NOISE, "")
		.replace(/\n#+\s*Current Tracker\s*\n\s*<tracker>\s*<\/tracker>\s*/gi, "\n")
		.replace(/<tracker>\s*<\/tracker>/g, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

/**
 * Removes any <tracker> block from a message's text (legacy inline mode, or trackers quoted in prose).
 * @param {string} text
 * @returns {string}
 */
function stripTrackerBlocks(text) {
	return String(text ?? "").replace(/<tracker>[\s\S]*?<\/tracker>/g, "").trim();
}

/**
 * Builds the structured chat messages for a tracker-agent request (see AGENTS.md, "Tracker agent
 * request layout"):
 *
 *   system    - the agent's rules (the system template rendered on its own)
 *   user      - reference material: the context template, with recent messages up to the message
 *               BEFORE the analysed one
 *   assistant - the current tracker (the state after that previous message) as the agent's own last output
 *   user      - the analysed message plus the request prompt
 *
 * The tracker therefore sits at its exact place in the timeline, the rules carry the system role, and
 * the request is the last thing the model reads. Turn order is user/assistant/user, so backends that
 * enforce alternation accept it without placeholders. {{trackerSystemPrompt}}, {{messageSummarizationSystemPrompt}}
 * and {{currentTracker}} render empty inside the context template: their content travels in its own turn.
 * @param {object} args
 * @param {number} args.mesNum - The analysed message (the tracker produced describes the state after it).
 * @param {string} args.includedFields
 * @param {string} args.systemTemplate
 * @param {string} args.contextTemplate
 * @param {string} args.requestTemplate
 * @param {string} [args.recentMessagesTemplate]
 * @param {string|null} [args.firstStageMessage] - Two-stage only: the changes list from stage one.
 * @returns {Promise<Array<{role: string, content: string}>>}
 */
async function buildTrackerAgentMessages({ mesNum, includedFields, systemTemplate, contextTemplate, requestTemplate, recentMessagesTemplate = "", firstStageMessage = null }) {
	const systemPrompt = cleanPromptPiece(getSystemPrompt(systemTemplate || "", includedFields));
	const characterDescriptions = getCharacterDescriptions();
	const worldInfo = await getActiveWorldInfo(mesNum);
	const trackerExamples = getExampleTrackers(includedFields);
	// Context stops at the message before the analysed one; the analysed message goes in the final turn.
	const recentMessages = recentMessagesTemplate ? (getRecentMessages(recentMessagesTemplate, mesNum - 1, includedFields) || "") : "";
	const trackerFieldPrompt = getTrackerPrompt(extensionSettings.trackerDef, includedFields);

	const vars = {
		trackerSystemPrompt: "",
		messageSummarizationSystemPrompt: "",
		currentTracker: "",
		characterDescriptions,
		worldInfo,
		trackerExamples,
		recentMessages,
		trackerFormat: extensionSettings.trackerFormat,
		trackerFieldPrompt,
		firstStageMessage: firstStageMessage || "",
	};
	const context = cleanPromptPiece(formatTemplate(contextTemplate || "", vars));

	// getCurrentTracker(mesNum) is the state BEFORE mesNum (post-state of the previous message).
	const currentTracker = getCurrentTracker(mesNum, includedFields);
	const assistant = `<tracker>\n${currentTracker}\n</tracker>`;

	const latest = chat[mesNum];
	const latestMessage = latest ? `${latest.name}: ${stripTrackerBlocks(latest.mes)}` : "";
	let request = cleanPromptPiece(getRequestPrompt(requestTemplate || "", mesNum, includedFields, firstStageMessage));
	if (latestMessage && !/{{\s*(?:message|latestMessage)\s*}}/.test(requestTemplate || "")) {
		// The analysed message must be in the final turn; templates without a message macro get it here.
		request = `### Latest Message\n${latestMessage}\n\n${request}`;
	}

	const messages = [];
	if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
	messages.push({ role: "user", content: context || "(no additional context)" });
	messages.push({ role: "assistant", content: assistant });
	messages.push({ role: "user", content: request });
	return messages;
}

/**
 * Scans the recent chat messages for active World Info / lorebook entries and returns their
 * combined text, so the tracker is built with the same lore context the roleplay sees. Runs as a
 * dry run (emits no events) and never throws — returns "" if World Info is unavailable or errors.
 * @param {number} mesNum - The message index up to which to scan.
 * @returns {Promise<string>} The activated world info text, or "".
 */
async function getActiveWorldInfo(mesNum) {
	try {
		const ctx = getContext();
		if (typeof ctx.getWorldInfoPrompt !== "function") return "";

		// Same window the tracker feeds the model: recent non-system messages, tracker blocks stripped.
		const messages = chat
			.filter((c, index) => !c.is_system && index <= mesNum)
			.slice(-extensionSettings.numberOfMessages)
			.map((c) => `${c.name}: ${c.mes.replace(/<tracker>[\s\S]*?<\/tracker>/g, "").trim()}`);

		if (messages.length === 0) return "";

		// getWorldInfoPrompt expects the chat most-recent-first; dryRun=true so it emits no events.
		const chatForWI = messages.slice().reverse();
		const maxContext = Number(ctx.maxContext) || 8192;
		const { worldInfoString } = await ctx.getWorldInfoPrompt(chatForWI, maxContext, true);
		return (worldInfoString || "").trim();
	} catch (e) {
		warn(`[Tracker Enhanced] Failed to gather world info for tracker:`, e?.message);
		return "";
	}
}

/**
 * Retrieves the system prompt. {{charNames}}, {{defaultTracker}}, {{trackerFormat}}
 * @param {string} template
 * @param {string} includedFields
 * @returns {string} The system prompt.
 */
function getSystemPrompt(template, includedFields) {
	let charNames = [name1];

	// Add group members if in a group
	if (selected_group) {
		const group = groups.find((g) => g.id == selected_group);
		const active = group.members.filter((m) => !group.disabled_members.includes(m));
		active.forEach((m) => {
			const char = characters.find((c) => c.avatar == m);
			charNames.push(char.name);
		});
	} else if (this_chid) {
		const char = characters[this_chid];
		charNames.push(char.name);
	}

	// Join character names
	let namesJoined;
	if (charNames.length === 1) namesJoined = charNames[0];
	else if (charNames.length === 2) namesJoined = charNames.join(" and ");
	else namesJoined = charNames.slice(0, -1).join(", ") + ", and " + charNames.slice(-1);

	let defaultTrackerVal = getDefaultTracker(extensionSettings.trackerDef, includedFields, OUTPUT_FORMATS[extensionSettings.trackerFormat]);
	if (extensionSettings.trackerFormat == trackerFormat.JSON) {
		defaultTrackerVal = JSON.stringify(defaultTrackerVal, null, 2);
	}

	const vars = {
		charNames: namesJoined,
		defaultTracker: defaultTrackerVal,
		trackerFormat: extensionSettings.trackerFormat,
	};

	return formatTemplate(template, vars);
}

/**
 * Reads the character summary produced by the Tech-Summarize extension, if it's installed and
 * populated. Tech-Summarize stores it at extension_settings['tech_summarize'].sections.characters.content
 * (the same value backing its {{summary_characters}} macro). The tracker uses its own template engine,
 * so the macro isn't resolved here — we read the stored value directly.
 * @returns {string} The session character summary, or "" when absent/empty.
 */
function getSessionCharacters() {
	try {
		const content = getContext().extensionSettings?.["tech_summarize"]?.sections?.characters?.content;
		return (content || "").trim();
	} catch (e) {
		warn(`[Tracker Enhanced] Failed to read Tech-Summarize character summary:`, e?.message);
		return "";
	}
}

/**
 * Retrieves character descriptions. {{char}}, {{charDescription}}
 */
function getCharacterDescriptions() {
	const characterDescriptions = [];

	// Get main character's persona
	let { persona } = getCharacterCardFields();
	if (persona) {
		characterDescriptions.push({ name: name1, description: persona });
	}

	// Get group members' descriptions if in a group
	if (selected_group) {
		const group = groups.find((g) => g.id == selected_group);
		const active = group.members.filter((m) => !group.disabled_members.includes(m));
		active.forEach((m) => {
			const char = characters.find((c) => c.avatar == m);
			characterDescriptions.push({ name: char.name, description: char.description });
		});
	} else if (this_chid) {
		const char = characters[this_chid];
		characterDescriptions.push({ name: char.name, description: char.description });
	}

	let charDescriptionString = "";
	const template = extensionSettings.characterDescriptionTemplate;
	characterDescriptions.forEach((char) => {
		charDescriptionString +=
			formatTemplate(template, {
				char: char.name,
				charDescription: char.description,
			}) + "\n\n";
	});

	let result = charDescriptionString.trim();

	// Fold in the Tech-Summarize character summary when present, so the tracker stays grounded in the
	// session's accumulated character state (important for world consistency on long RPs).
	const sessionCharacters = getSessionCharacters();
	if (sessionCharacters) {
		result += `\n\n### Session Characters\n${sessionCharacters}`;
	}

	return result.trim();
}

/**
 * Retrieves recent messages up to a certain number and formats them. {{char}}, {{message}}, {{tracker}}, {{#if tracker}}...{{/if}}
 */
function getRecentMessages(template, mesNum, includedFields) {
	const messages = chat.filter((c, index) => !c.is_system && index <= mesNum).slice(-extensionSettings.numberOfMessages);
	if (messages.length === 0) return null;

	return messages
		.map((c) => {
			const name = c.name;
			const message = c.mes.replace(/<tracker>[\s\S]*?<\/tracker>/g, "").trim();

			let hasTracker = c.tracker && Object.keys(c.tracker).length !== 0;
			let trackerContent = "";
			if (hasTracker) {
				try {
					trackerContent = getTracker(c.tracker, extensionSettings.trackerDef, includedFields, false, OUTPUT_FORMATS[extensionSettings.trackerFormat]);
					if (extensionSettings.trackerFormat == trackerFormat.JSON) {
						trackerContent = JSON.stringify(trackerContent, null, 2);
					}
				} catch (e) {
					warn(e);
				}
			}

			let replaced = formatTemplate(template, { char: name, message });
			replaced = conditionalSection(replaced, "tracker", hasTracker && !!trackerContent, trackerContent);
			return replaced;
		})
		.join("\n");
}

/**
 * Retrieves the current tracker.
 */
function getCurrentTracker(mesNum, includedFields) {
	debug("Getting current tracker for message:", { mesNum });
	// "Current" tracker for the agent = the state before `mesNum` (post-state of the previous message).
	// The message's own tracker is deliberately ignored: it is what we are about to replace.
	let returnTracker;
	const lastMesWithTrackerIndex = getLastMessageWithTracker(mesNum - 1);
	const lastMesWithTracker = lastMesWithTrackerIndex !== null ? chat[lastMesWithTrackerIndex] : null;
	if (lastMesWithTracker) returnTracker = getTracker(lastMesWithTracker.tracker, extensionSettings.trackerDef, includedFields, false, OUTPUT_FORMATS[extensionSettings.trackerFormat]);
	else returnTracker = getDefaultTracker(extensionSettings.trackerDef, includedFields, OUTPUT_FORMATS[extensionSettings.trackerFormat]);

	if (extensionSettings.trackerFormat == trackerFormat.JSON) {
		returnTracker = JSON.stringify(returnTracker, null, 2);
	}

	return returnTracker;
}

/**
 * Retrieves the example trackers.
 */
function getExampleTrackers(includedFields) {
	debug("Getting example trackers");
	let trackerExamples = getExampleTrackersFromDef(extensionSettings.trackerDef, includedFields, OUTPUT_FORMATS[extensionSettings.trackerFormat]);
	if (extensionSettings.trackerFormat == trackerFormat.JSON) {
		trackerExamples = trackerExamples.map((ex) => JSON.stringify(ex, null, 2));
	}
	trackerExamples = "<START>\n<tracker>\n" + trackerExamples.join("\n</tracker>\n<END>\n<START>\n<tracker>\n") + "\n</tracker>\n<END>";

	return trackerExamples;
}

/**
 * Retrieves the request prompt. {{trackerFieldPrompt}}, {{trackerFormat}}, {{message}}, {{firstStageMessage}}
 * @param {string} template - The request prompt template from extensionSettings.
 * @param {number|null} mesNum - The message number.
 * @param {string} includedFields
 * @param {string|null} firstStage - The first stage message (changes list) if in two-stage mode.
 */
export function getRequestPrompt(template, mesNum = null, includedFields, firstStage = null) {
	let messageText = "";
	let latestMessage = "";
	if (mesNum != null && chat[mesNum]) {
		const message = chat[mesNum];
		messageText = stripTrackerBlocks(message.mes);
		latestMessage = `${message.name}: ${messageText}`;
	}

	const trackerFieldPromptVal = getTrackerPrompt(extensionSettings.trackerDef, includedFields);

	// {{defaultTracker}} is offered alongside the other macros (some request prompts
	// uses it); without it the literal macro text was sent to the model.
	let defaultTrackerVal = getDefaultTracker(extensionSettings.trackerDef, includedFields, OUTPUT_FORMATS[extensionSettings.trackerFormat]);
	if (extensionSettings.trackerFormat == trackerFormat.JSON) {
		defaultTrackerVal = JSON.stringify(defaultTrackerVal, null, 2);
	}

	const vars = {
		message: messageText,
		latestMessage,
		trackerFieldPrompt: trackerFieldPromptVal,
		trackerFormat: extensionSettings.trackerFormat,
		defaultTracker: defaultTrackerVal,
		// Default to "" so a custom single-stage prompt containing {{firstStageMessage}} doesn't
		// leak the unresolved macro into the request.
		firstStageMessage: "",
	};

	// If two-stage mode and firstStage is provided and the template includes {{firstStageMessage}}, add it
	if (extensionSettings.generationMode === generationModes.TWO_STAGE && firstStage && template.includes("{{firstStageMessage}}")) {
		vars.firstStageMessage = firstStage;
	}

	return formatTemplate(template, vars);
}

// #endregion
