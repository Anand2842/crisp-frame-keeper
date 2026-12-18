import { headers } from "next/headers";
import { demoRole } from "../lib/demo";
import { Portal } from "./portal";

export default async function Home() {
  return <Portal demo={demoRole((await headers()).get("host"))} />;
}
