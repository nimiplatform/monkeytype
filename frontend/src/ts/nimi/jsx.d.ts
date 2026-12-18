import type {
  NimiModelPillIntrinsicProps,
  NimiShellIntrinsicProps,
} from "@nimiplatform/app-shell";

declare module "solid-js" {
  // oxlint-disable-next-line typescript/no-namespace
  namespace JSX {
    // oxlint-disable-next-line typescript/consistent-type-definitions
    interface IntrinsicElements {
      "nimi-shell": NimiShellIntrinsicProps;
      "nimi-model-pill": NimiModelPillIntrinsicProps;
    }
  }
}
