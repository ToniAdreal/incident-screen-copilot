"use client";

import { usePersistedModel } from "@/hooks/use-persisted-model";
import { localChatStorage } from "@/lib/local-storage";
import { MODEL_OPTIONS } from "@/lib/models";
import { OPENUI_LOGO, STARTERS } from "@/lib/starters";
import { library, ThemeProvider } from "@openuidev/intelligent-ui-library";
import {
  AgentInterface,
  fetchLLM,
  ModelSwitcher,
  useOpenuiCloudStorage,
  useThemeModePreference,
  vercelAIAdapter,
  vercelAIMessageFormat,
  WelcomeMascot,
} from "@openuidev/react-ui";
import { useEffect, useState } from "react";

export default function CloudChat() {
  // Follows the system theme until the footer toggle is first used, then
  // remembers the choice.
  const { setPreference, mode } = useThemeModePreference();
  const [selectedModel, setSelectedModel] = usePersistedModel();
  // The route returns the AI SDK's native UIMessage stream, so the browser
  // decodes it with the SDK's own adapter and message format.
  const llm = fetchLLM({
    url: "/api/chat",
    streamAdapter: vercelAIAdapter(),
    messageFormat: vercelAIMessageFormat,
    body: { model: selectedModel },
  });

  const cloudStorage = useOpenuiCloudStorage({
    token: "/api/frontend-token",
    apiBaseUrl: "https://api.thesys.dev",
    features: { artifact: false },
  });

  // Without a Thesys key the server runs the local demo analyzer; threads
  // then live in the browser instead of OpenUI Cloud.
  const [gateway, setGateway] = useState<boolean | null>(null);
  useEffect(() => {
    fetch("/api/mode")
      .then((res) => res.json())
      .then((data: { gateway?: boolean }) => setGateway(Boolean(data.gateway)))
      .catch(() => setGateway(false));
  }, []);
  const storage = gateway ? cloudStorage : localChatStorage;

  return (
    <ThemeProvider mode={mode}>
      <AgentInterface
        storage={storage}
        llm={llm}
        componentLibrary={library}
        logoUrl={OPENUI_LOGO}
        theme={{ mode }}
        starters={STARTERS}
      >
        <AgentInterface.SidebarHeader agentName="Incident Screen Copilot" />
        <AgentInterface.SidebarFooter>
          <AgentInterface.ThemeModeToggle mode={mode} onModeChange={setPreference} />
        </AgentInterface.SidebarFooter>
        <AgentInterface.MobileHeader
          agentName=""
          logo={
            <ModelSwitcher
              models={MODEL_OPTIONS}
              value={selectedModel}
              onValueChange={setSelectedModel}
            />
          }
        />
        <AgentInterface.ThreadHeader
          showChatTitle={false}
          start={
            <ModelSwitcher
              models={MODEL_OPTIONS}
              value={selectedModel}
              onValueChange={setSelectedModel}
            />
          }
        />
        <AgentInterface.Welcome
          image={<WelcomeMascot />}
          title="Paste a log. Get an incident screen."
          starterVariant="card"
          glowAnimation
        />
      </AgentInterface>
    </ThemeProvider>
  );
}
