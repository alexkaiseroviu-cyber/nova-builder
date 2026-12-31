import {
  NOVA_PLUGIN_MANIFEST_VERSION,
  PLUGIN_PERMISSIONS,
  type PluginCommand,
  type PluginCommandAction,
  type PluginManifest,
  type PluginPermission,
} from "./contracts";

const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_COMMANDS = 40;
const MAX_FILE_BYTES = 128 * 1024;
const PLUGIN_ID_PATTERN = /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/;
const COMMAND_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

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
    default:
      throw new PluginManifestValidationError(
        `commands[${index}] uses an unsupported action type.`
      );
  }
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

  if (raw.manifestVersion !== NOVA_PLUGIN_MANIFEST_VERSION) {
    throw new PluginManifestValidationError(
      `manifestVersion must be ${NOVA_PLUGIN_MANIFEST_VERSION}.`
    );
  }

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
      !PLUGIN_PERMISSIONS.includes(permission as PluginPermission)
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

  if (!Array.isArray(raw.commands) || raw.commands.length === 0) {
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
    if (!permissions.includes(requiredPermission)) {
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

  return {
    manifestVersion: NOVA_PLUGIN_MANIFEST_VERSION,
    id,
    name,
    version,
    description,
    author,
    ...(homepage ? { homepage } : {}),
    permissions,
    commands,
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
  }
}
