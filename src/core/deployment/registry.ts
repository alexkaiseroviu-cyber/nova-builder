import type {
  DeploymentCapabilityReport,
  DeploymentConnector,
  DeploymentTargetConfig,
} from "./contracts";

export class DuplicateDeploymentConnectorError extends Error {
  constructor(connectorId: string) {
    super(`Deployment connector "${connectorId}" is already registered.`);
    this.name = "DuplicateDeploymentConnectorError";
  }
}

export class DeploymentConnectorRegistry {
  private readonly connectors = new Map<string, DeploymentConnector>();

  public register(connector: DeploymentConnector): void {
    const id = connector.id.trim();
    if (!id) {
      throw new Error("Deployment connector id cannot be empty.");
    }
    if (this.connectors.has(id)) {
      throw new DuplicateDeploymentConnectorError(id);
    }
    this.connectors.set(id, connector);
  }

  public unregister(connectorId: string): boolean {
    return this.connectors.delete(connectorId);
  }

  public has(connectorId: string): boolean {
    return this.connectors.has(connectorId);
  }

  public get(connectorId: string): DeploymentConnector | undefined {
    return this.connectors.get(connectorId);
  }

  public list(): DeploymentConnector[] {
    return Array.from(this.connectors.values());
  }

  public discoverCapabilities(
    configsByConnector?: Record<string, Partial<DeploymentTargetConfig>>
  ): DeploymentCapabilityReport[] {
    return this.list().map((connector) => ({
      id: connector.id,
      name: connector.name,
      kind: connector.kind,
      capabilities: connector.capabilities,
      status: connector.getStatus(configsByConnector?.[connector.id]),
    }));
  }
}
