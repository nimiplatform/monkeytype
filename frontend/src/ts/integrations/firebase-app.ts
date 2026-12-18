import {
  FirebaseApp,
  FirebaseOptions,
  getApp,
  getApps,
  initializeApp,
} from "firebase/app";
import { isNimiRuntimeBuild } from "../nimi/asset-url";

let appPromise: Promise<FirebaseApp> | undefined;

/**
 * The Firebase app, shared by the Firebase auth provider and analytics:
 * initialised on first use (or reused), retried after a failed load.
 */
export async function getFirebaseApp(): Promise<FirebaseApp> {
  appPromise ??= loadApp().catch((e: unknown) => {
    appPromise = undefined;
    throw e;
  });
  return appPromise;
}

async function loadApp(): Promise<FirebaseApp> {
  if (isNimiRuntimeBuild()) {
    throw new Error("Firebase is disabled in Nimi offline mode");
  }
  const { firebaseConfig } = (await import(
    "../constants/firebase-config-example"
  )) as {
    firebaseConfig: FirebaseOptions;
  };
  return getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
}
