// Resolves secrets from env first, then Google Secret Manager.
// Caches successful lookups in-process. The Secret Manager client is
// imported lazily so local dev never pulls in the GCP SDK.

const cache = new Map<string, string>()

export const getSecret = async (name: string): Promise<string | null> => {
  if (cache.has(name)) return cache.get(name)!

  const fromEnv = process.env[name]
  if (fromEnv !== undefined && fromEnv !== '') {
    cache.set(name, fromEnv)
    return fromEnv
  }

  const project = process.env['GCP_PROJECT']
  if (!project) return null

  const { SecretManagerServiceClient } = await import('@google-cloud/secret-manager')
  const client = new SecretManagerServiceClient()
  const [version] = await client.accessSecretVersion({
    name: `projects/${project}/secrets/${name}/versions/latest`,
  })
  const payload = version.payload?.data?.toString()
  if (!payload) return null

  cache.set(name, payload)
  return payload
}

export const requireSecret = async (name: string): Promise<string> => {
  const v = await getSecret(name)
  if (v === null) throw new Error(`Required secret ${name} is not set in env or Secret Manager`)
  return v
}
