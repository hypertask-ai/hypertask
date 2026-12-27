import { cert, getApp, initializeApp, type App } from 'firebase-admin/app'
import { getAuth as getFirebaseAuth } from 'firebase-admin/auth'
import { getFirebaseServiceAccount } from '@/lib/firebaseServiceAccount'

let firebaseAdminApp: App | undefined

export function getFirebaseAdmin(): App {
  if (firebaseAdminApp) return firebaseAdminApp

  try {
    firebaseAdminApp = getApp()
    return firebaseAdminApp
  } catch (error) {
    console.warn("[firebase-admin] No existing app to reuse, initializing", error instanceof Error ? error.message : "unknown")
  }

  const serviceAccount = getFirebaseServiceAccount()

  console.log(`🔥 Initializing Firebase Admin for project: ${serviceAccount.project_id}`)

  try {
    firebaseAdminApp = initializeApp({
      credential: cert({
        projectId: serviceAccount.project_id,
        clientEmail: serviceAccount.client_email,
        privateKey: serviceAccount.private_key,
      }),
      projectId: serviceAccount.project_id,
    })
  } catch (initializationError) {
    try {
      firebaseAdminApp = getApp()
    } catch {
      throw initializationError
    }
  }

  console.log(`✅ Firebase Admin initialized successfully for project: ${firebaseAdminApp.options.projectId}`)
  return firebaseAdminApp
}

export function getAuth() {
  return getFirebaseAuth(getFirebaseAdmin())
}

export function debugFirebaseAdmin() {
  const app = getFirebaseAdmin()
  const credential = app.options.credential as { clientEmail?: string; privateKey?: string } | undefined
  return {
    projectId: app.options.projectId,
    clientEmail: credential?.clientEmail,
    hasPrivateKey: !!credential?.privateKey,
    appName: app.name,
  }
}
