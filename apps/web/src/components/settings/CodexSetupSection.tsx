import type { EnvironmentId, ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingsRow } from "./settingsLayout";

export function CodexSetupSection(props: {
  readonly needsLocalSetup: boolean;
  readonly readOnly: boolean;
  readonly onUseLocalCli: () => void;
}) {
  const gt = useGT();
  return (
    <SettingsRow
      title={gt`Codex CLI`}
      description={gt`Use your installed Codex CLI. If it asks for an account, run codex login once on this computer.`}
      control={
        props.needsLocalSetup ? (
          <Button
            variant="outline"
            size="xs"
            disabled={props.readOnly}
            onClick={props.onUseLocalCli}
          >
            <T>Use local Codex</T>
          </Button>
        ) : undefined
      }
    />
  );
}

export function CodexManagedRuntimeFields({
  environmentId,
  instanceId,
  provider,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider | undefined;
}) {
  const gt = useGT();
  const installation = useEnvironmentQuery(
    serverEnvironment.providerInstallState({
      environmentId,
      input: { instanceId },
    }),
    useMessages(),
  );
  const executablePath = installation.data?.executablePath ?? "";
  return (
    <>
      <SettingsRow
        title={gt`Binary path`}
        description={gt`Selected by T3 Code.`}
        control={
          <div className="w-full sm:w-80">
            <Input
              aria-label={gt`Codex binary path`}
              value={executablePath}
              title={executablePath}
              placeholder={installation.error ? gt`Could not read runtime path` : gt`Not installed`}
              disabled
            />
          </div>
        }
      />
      <SettingsRow
        title={gt`CODEX_HOME path`}
        description={gt`Shared Codex config, sessions, and state.`}
        control={
          <div className="w-full sm:w-80">
            <Input
              aria-label={gt`Codex home path`}
              value={provider?.runtimePaths?.homePath ?? ""}
              title={provider?.runtimePaths?.homePath}
              placeholder={gt({ context: "path cannot be read" })`Unavailable`}
              disabled
            />
          </div>
        }
      />
      <SettingsRow
        title={gt`Shadow home path`}
        description={
          provider?.runtimePaths?.shadowHomePath
            ? gt`Account-specific home sharing the Codex state above.`
            : gt`This instance uses the shared Codex home directly.`
        }
        control={
          <div className="w-full sm:w-80">
            <Input
              aria-label={gt`Codex shadow home path`}
              value={provider?.runtimePaths?.shadowHomePath ?? ""}
              title={provider?.runtimePaths?.shadowHomePath ?? undefined}
              placeholder={
                provider?.runtimePaths
                  ? gt`Not used`
                  : gt({ context: "path cannot be read" })`Unavailable`
              }
              disabled
            />
          </div>
        }
      />
    </>
  );
}
