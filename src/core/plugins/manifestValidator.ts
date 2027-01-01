import {
  APPROVED_PLUGIN_EVENTS,
  NOVA_PLUGIN_MANIFEST_V2,
  NOVA_PLUGIN_MANIFEST_VERSION,
  NOVA_PLUGIN_SDK_VERSION,
  PLUGIN_CAPABILITIES,
  type NovaPluginManifestVersion,
  type PluginCategory,
  type PluginCommand,
  type PluginCommandAction,
  type PluginEventName,
  type PluginManifest,
  type PluginPermission,
  type PluginPublisherInfo,
  type PluginUIExtensionDeclaration,
  type PluginUIExtensionPoint,
} from "./contracts";
import { isPrivateOrLoopbackHost } from "./capabilities";

const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_COMMANDS = 40;
const MAX_UI_EXTENSIONS = 24;
const MAX_FILE_BYTES = 128 * 1024;
const PLUGIN_ID_PATTERN = /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/;
const COMMAND_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const HANDLER_NAME_PATTERN = /^[a-zA-Z_$][a-zA-Z0-9_$-]{0,63}$/;
const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SEMVER_RANGE_PATTERN =
  /^(?:\^|~|>=|<=|>|<|=)?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;

const VALID_EXTENSION_POINTS: readonly PluginUIExtensionPoint[] = [
  "editor-panel",
  "workspace-tool",
  "toolbar-command",
  "context-menu-action",
  "project-inspector",
  "property-panel",
  "developer-utility",
];

const VALID_CATEGORIES: readonly PluginCategory[] = [
  "productivity",
  "editor",
  "ai",
  "ui",
  "testing",
  "deployment",
  "developer-tools",
  "other",
];

export class PluginManifestValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginManifestValidationError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(
  value: unknown,
  field: string,
  maximum: number
): string {
  if (typeof value !== "string") {
    throw new PluginManifestValidationError(`${field} must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maximum) {
    throw new PluginManifestValidationError(
      `${field} must contain between 1 and ${maximum} characters.`
    );
  }
  return trimmed;
}

function validateHttpsUrl(value: unknown, field: string): string {
  const raw = requiredString(value, field, 2048);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new PluginManifestValidationError(`${field} must be a valid HTTPS URL.`);
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    !parsed.hostname
  ) {
    throw new PluginManifestValidationError(
      `${field} must use HTTPS and must not contain embedded credentials.`
    );
  }
  return parsed.toString();
}

export function isSafePluginFilePath(path: string): boolean {
  if (
    !path ||
    path.length > 240 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0") ||
    path.includes(":")
  ) {
    return false;
  }

  const segments = path.split("/");
  if (
    segments.some(
      (segment) =>
        !segment ||
        segment === "." ||
        segment === ".." ||
        segment.startsWith(".env") ||
        segment === ".git" ||
        segment === "node_modules" ||
        segment === ".nova-data"
    )
  ) {
    return false;
  }

  return true;
}

function parseAction(raw: unknown, index: number): PluginCommandAction {
  if (!isRecord(raw) || typeof raw.type !== "string") {
    throw new PluginManifestValidationError(
      `commands[${index}].action must be a supported action object.`
    );
  }

  switch (raw.type) {
    case "create-file": {
      const path = requiredString(raw.path, `commands[${index}].action.path`, 240);
      if (!isSafePluginFilePath(path)) {
        throw new PluginManifestValidationError(
          `commands[${index}] contains an unsafe project file path.`
        );
      }
      if (typeof raw.content !== "string" || raw.content.length > MAX_FILE_BYTES) {
        throw new PluginManifestValidationError(
          `commands[${index}].action.content must be a string no larger than ${MAX_FILE_BYTES} characters.`
        );
      }
      return { type: "create-file", path, content: raw.content };
    }
    case "copy-text": {
      if (
        typeof raw.text !== "string" ||
        !raw.text.trim() ||
        raw.text.length > 8192
      ) {
        throw new PluginManifestValidationError(
          `commands[${index}].action.text must contain 1–8192 characters.`
        );
      }
      return { type: "copy-text", text: raw.text };
    }
    case "open-url":
      return {
        type: "open-url",
        url: validateHttpsUrl(raw.url, `commands[${index}].action.url`),
      };
    case "runtime-handler": {
      const handler = requiredString(
        raw.handler,
        `commands[${index}].action.handler`,
        64
      );
      if (!HANDLER_NAME_PATTERN.test(handler)) {
        throw new PluginManifestValidationError(
          `commands[${index}].action.handler must be a valid identifier.`
        );
      }
      return { type: "runtime-handler", handler };
    }
    default:
      throw new PluginManifestValidationError(
        `commands[${index}] uses an unsupported action type.`
      );
  }
}

function requiredPermissionForExtensionPoint(
  point: PluginUIExtensionPoint
): PluginPermission {
  switch (point) {
    case "toolbar-command":
      return "ui.toolbar.register";
    case "context-menu-action":
      return "ui.contextMenu.register";
    default:
      return "editor.panels.register";
  }
}

function parseUiExtensions(
  raw: unknown,
  permissions: readonly PluginPermission[],
  commandIds: ReadonlySet<string>
): PluginUIExtensionDeclaration[] {
  if (!Array.isArray(raw)) {
    throw new PluginManifestValidationError("uiExtensions must be an array.");
  }
  if (raw.length > MAX_UI_EXTENSIONS) {
    throw new PluginManifestValidationError(
      `A plugin may declare at most ${MAX_UI_EXTENSIONS} UI extensions.`
    );
  }
  const seen = new Set<string>();
  return raw.map((item, index) => {
    if (!isRecord(item)) {
      throw new PluginManifestValidationError(
        `uiExtensions[${index}] must be an object.`
      );
    }
    const id = requiredString(item.id, `uiExtensions[${index}].id`, 40);
    if (!COMMAND_ID_PATTERN.test(id)) {
      throw new PluginManifestValidationError(
        `uiExtensions[${index}].id must be a lowercase kebab-case identifier.`
      );
    }
    if (seen.has(id)) {
      throw new PluginManifestValidationError(`Duplicate UI extension id: ${id}.`);
    }
    seen.add(id);

    if (
      typeof item.point !== "string" ||
      !VALID_EXTENSION_POINTS.includes(item.point as PluginUIExtensionPoint)
    ) {
      throw new PluginManifestValidationError(
        `uiExtensions[${index}].point is not a supported extension point.`
      );
    }
    const point = item.point as PluginUIExtensionPoint;
    const reqPerm = requiredPermissionForExtensionPoint(point);
    if (!permissions.includes(reqPerm)) {
      throw new PluginManifestValidationError(
        `UI extension "${id}" requires the declared permission "${reqPerm}".`
      );
    }

    const title = requiredString(item.title, `uiExtensions[${index}].title`, 64);
    const description =
      item.description === undefined
        ? undefined
        : requiredString(item.description, `uiExtensions[${index}].description`, 240);
    const commandId =
      item.commandId === undefined
        ? undefined
        : requiredString(item.commandId, `uiExtensions[${index}].commandId`, 40);
    if (commandId && !commandIds.has(commandId)) {
      throw new PluginManifestValidationError(
        `UI extension "${id}" references unknown commandId "${commandId}".`
      );
    }
    const icon =
      item.icon === undefined
        ? undefined
        : requiredString(item.icon, `uiExtensions[${index}].icon`, 32);

    return {
      id,
      point,
      title,
      ...(description ? { description } : {}),
      ...(commandId ? { commandId } : {}),
      ...(icon ? { icon } : {}),
    };
  });
}

function parsePublisher(raw: unknown): PluginPublisherInfo {
  if (!isRecord(raw)) {
    throw new PluginManifestValidationError("publisher must be an object.");
  }
  const name = requiredString(raw.name, "publisher.name", 80);
  const id =
    raw.id === undefined
      ? undefined
      : requiredString(raw.id, "publisher.id", 64);
  const website =
    raw.website === undefined
      ? undefined
      : validateHttpsUrl(raw.website, "publisher.website");
  return {
    name,
    ...(id ? { id } : {}),
    ...(website ? { website } : {}),
    verified: false, // Self-declared manifests can never assert verified trust
  };
}

export function validatePluginManifest(raw: unknown): PluginManifest {
  if (!isRecord(raw)) {
    throw new PluginManifestValidationError("Plugin manifest must be a JSON object.");
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(raw);
  } catch {
    throw new PluginManifestValidationError("Plugin manifest is not serializable.");
  }
  if (serialized.length > MAX_MANIFEST_BYTES) {
    throw new PluginManifestValidationError(
      `Plugin manifest exceeds the ${MAX_MANIFEST_BYTES}-character limit.`
    );
  }

  if (
    raw.manifestVersion !== NOVA_PLUGIN_MANIFEST_VERSION &&
    raw.manifestVersion !== NOVA_PLUGIN_MANIFEST_V2
  ) {
    throw new PluginManifestValidationError(
      `manifestVersion must be ${NOVA_PLUGIN_MANIFEST_VERSION} or ${NOVA_PLUGIN_MANIFEST_V2}.`
    );
  }
  const manifestVersion: NovaPluginManifestVersion = raw.manifestVersion;

  const id = requiredString(raw.id, "id", 64);
  if (!PLUGIN_ID_PATTERN.test(id)) {
    throw new PluginManifestValidationError(
      "id must be a lowercase package identifier using letters, numbers, dots, or hyphens."
    );
  }

  const name = requiredString(raw.name, "name", 64);
  const version = requiredString(raw.version, "version", 64);
  if (!SEMVER_PATTERN.test(version)) {
    throw new PluginManifestValidationError("version must use semantic versioning.");
  }

  const description = requiredString(raw.description, "description", 500);
  const author = requiredString(raw.author, "author", 80);
  const homepage =
    raw.homepage === undefined
      ? undefined
      : validateHttpsUrl(raw.homepage, "homepage");

  if (!Array.isArray(raw.permissions)) {
    throw new PluginManifestValidationError("permissions must be an array.");
  }

  const permissions: PluginPermission[] = [];
  for (const permission of raw.permissions) {
    if (
      typeof permission !== "string" ||
      !PLUGIN_CAPABILITIES.includes(permission as PluginPermission)
    ) {
      throw new PluginManifestValidationError(
        `Unsupported plugin permission: ${String(permission)}.`
      );
    }
    if (permissions.includes(permission as PluginPermission)) {
      throw new PluginManifestValidationError(
        `Duplicate plugin permission: ${permission}.`
      );
    }
    permissions.push(permission as PluginPermission);
  }

  if (!Array.isArray(raw.commands)) {
    throw new PluginManifestValidationError(
      "commands must be an array of supported commands."
    );
  }
  if (
    manifestVersion === NOVA_PLUGIN_MANIFEST_VERSION &&
    raw.commands.length === 0
  ) {
    throw new PluginManifestValidationError(
      "commands must contain at least one supported command."
    );
  }
  if (raw.commands.length > MAX_COMMANDS) {
    throw new PluginManifestValidationError(
      `A plugin may declare at most ${MAX_COMMANDS} commands.`
    );
  }

  const commandIds = new Set<string>();
  const commands: PluginCommand[] = raw.commands.map((item, index) => {
    if (!isRecord(item)) {
      throw new PluginManifestValidationError(
        `commands[${index}] must be an object.`
      );
    }
    const commandId = requiredString(item.id, `commands[${index}].id`, 40);
    if (!COMMAND_ID_PATTERN.test(commandId)) {
      throw new PluginManifestValidationError(
        `commands[${index}].id must be a lowercase kebab-case identifier.`
      );
    }
    if (commandIds.has(commandId)) {
      throw new PluginManifestValidationError(
        `Duplicate command id: ${commandId}.`
      );
    }
    commandIds.add(commandId);

    const action = parseAction(item.action, index);
    const requiredPermission = permissionForAction(action);
    const hasEquivalent =
      permissions.includes(requiredPermission) ||
      (requiredPermission === "workspace.files.write" &&
        permissions.includes("workspace.files.create"));
    if (!hasEquivalent) {
      throw new PluginManifestValidationError(
        `Command "${commandId}" requires the declared permission "${requiredPermission}".`
      );
    }

    return {
      id: commandId,
      name: requiredString(item.name, `commands[${index}].name`, 64),
      description: requiredString(
        item.description,
        `commands[${index}].description`,
        240
      ),
      action,
    };
  });

  // Phase 13 optional fields
  let sdkVersion: string | undefined;
  if (raw.sdkVersion !== undefined) {
    sdkVersion = requiredString(raw.sdkVersion, "sdkVersion", 32);
    if (!SEMVER_RANGE_PATTERN.test(sdkVersion)) {
      throw new PluginManifestValidationError(
        "sdkVersion must be a valid semantic version or range (e.g. ^1.0.0)."
      );
    }
  }

  let entry: string | undefined;
  if (raw.entry !== undefined) {
    entry = requiredString(raw.entry, "entry", 120);
    if (!isSafePluginFilePath(entry) || !entry.endsWith(".js")) {
      throw new PluginManifestValidationError(
        "entry must be a safe relative .js path inside the plugin package."
      );
    }
  }

  let networkAllowlist: string[] | undefined;
  if (raw.networkAllowlist !== undefined) {
    if (!Array.isArray(raw.networkAllowlist)) {
      throw new PluginManifestValidationError("networkAllowlist must be an array.");
    }
    if (raw.networkAllowlist.length > 20) {
      throw new PluginManifestValidationError(
        "networkAllowlist may contain at most 20 endpoints."
      );
    }
    networkAllowlist = raw.networkAllowlist.map((entryUrl, idx) => {
      const normalized = validateHttpsUrl(entryUrl, `networkAllowlist[${idx}]`);
      const parsed = new URL(normalized);
      if (isPrivateOrLoopbackHost(parsed.hostname)) {
        throw new PluginManifestValidationError(
          `networkAllowlist[${idx}] must not target localhost or private network addresses.`
        );
      }
      return normalized;
    });
  }

  let events: PluginEventName[] | undefined;
  if (raw.events !== undefined) {
    if (!Array.isArray(raw.events)) {
      throw new PluginManifestValidationError("events must be an array.");
    }
    const uniqueEvents: PluginEventName[] = [];
    for (const evt of raw.events) {
      if (
        typeof evt !== "string" ||
        !APPROVED_PLUGIN_EVENTS.includes(evt as PluginEventName)
      ) {
        throw new PluginManifestValidationError(
          `Unsupported plugin event: ${String(evt)}.`
        );
      }
      if (!uniqueEvents.includes(evt as PluginEventName)) {
        uniqueEvents.push(evt as PluginEventName);
      }
    }
    if (uniqueEvents.length > 0 && !permissions.includes("events.subscribe")) {
      throw new PluginManifestValidationError(
        'Declaring events requires the "events.subscribe" permission.'
      );
    }
    events = uniqueEvents;
  }

  const uiExtensions =
    raw.uiExtensions === undefined
      ? undefined
      : parseUiExtensions(raw.uiExtensions, permissions, commandIds);

  let category: PluginCategory | undefined;
  if (raw.category !== undefined) {
    if (
      typeof raw.category !== "string" ||
      !VALID_CATEGORIES.includes(raw.category as PluginCategory)
    ) {
      throw new PluginManifestValidationError("category is not a valid plugin category.");
    }
    category = raw.category as PluginCategory;
  }

  const publisher =
    raw.publisher === undefined ? undefined : parsePublisher(raw.publisher);

  if (
    manifestVersion === NOVA_PLUGIN_MANIFEST_V2 &&
    commands.length === 0 &&
    (!uiExtensions || uiExtensions.length === 0) &&
    !entry
  ) {
    throw new PluginManifestValidationError(
      "Manifest v2 plugin must declare at least one command, UI extension, or runtime entry."
    );
  }

  return {
    manifestVersion,
    id,
    name,
    version,
    description,
    author,
    ...(homepage ? { homepage } : {}),
    permissions,
    commands,
    ...(sdkVersion ? { sdkVersion } : {}),
    ...(entry ? { entry } : {}),
    ...(networkAllowlist ? { networkAllowlist } : {}),
    ...(events ? { events } : {}),
    ...(uiExtensions ? { uiExtensions } : {}),
    ...(category ? { category } : {}),
    ...(publisher ? { publisher } : {}),
  };
}

/**
 * Explicit migration from Phase 12 Manifest v1 to Phase 13 Manifest v2.
 */
export function migrateManifestV1ToV2(manifest: PluginManifest): PluginManifest {
  if (manifest.manifestVersion === NOVA_PLUGIN_MANIFEST_V2) {
    return structuredClone(manifest);
  }
  return {
    ...structuredClone(manifest),
    manifestVersion: NOVA_PLUGIN_MANIFEST_V2,
    sdkVersion: `^${NOVA_PLUGIN_SDK_VERSION}`,
    category: manifest.category ?? "productivity",
  };
}

function permissionForAction(action: PluginCommandAction): PluginPermission {
  switch (action.type) {
    case "create-file":
      return "workspace.files.write";
    case "copy-text":
      return "clipboard.write";
    case "open-url":
      return "external.open";
    case "runtime-handler":
      return "editor.commands.register";
  }
}
