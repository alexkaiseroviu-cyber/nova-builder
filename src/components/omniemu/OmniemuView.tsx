import { OmniEmuApp } from "@nova/omniemu";
import "@nova/omniemu/styles.css";

export function OmniemuView() {
  return (
    <div
      className="omniemu-container"
      style={{ height: "calc(100vh - 3.5rem)", width: "100%" }}
    >
      <OmniEmuApp />
    </div>
  );
}
