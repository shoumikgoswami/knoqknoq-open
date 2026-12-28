import { render } from "preact";
import { App } from "./app";
import { createApi } from "./api";
import "./styles.css";

const tokenRef: { current: string | undefined } = { current: undefined };
const api = createApi(() => tokenRef.current, "");
render(<App api={api} tokenRef={tokenRef} />, document.getElementById("root")!);
