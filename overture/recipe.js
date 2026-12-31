export async function deploy(ctx) {
  const { domain, inputs, mode } = ctx.ctx;
  const issuer = (inputs.oidc_issuer || '').trim(), clientId = (inputs.oidc_client_id || '').trim(), secret = inputs.oidc_client_secret || '';
  if (!!issuer !== !!clientId) throw new Error('OIDC issuer 和 client ID 需要一起填写 / Fill in both the OIDC issuer and client ID');
  if (issuer && !/^https:\/\/[^\s?#@]+$/.test(issuer)) throw new Error('OIDC issuer 必须是 https 地址 / The OIDC issuer must be an https URL');

  await ctx.step('assets', 'running');
  const assets = await ctx.assets.upload();
  await ctx.step('assets', 'success');

  await ctx.step('worker', 'running');
  const { versionId } = await ctx.worker.uploadVersion({
    assets,
    ...(mode === 'overwrite' && !issuer && { preserveLiveVars: ['OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_NAME'] }),
  });
  await ctx.worker.switchTraffic(versionId);
  if (issuer && secret) await ctx.secrets.put('OIDC_CLIENT_SECRET', secret);
  await ctx.step('worker', 'success');

  if (domain) {
    await ctx.step('domain', 'running');
    await ctx.domains.attach(domain);
    await ctx.step('domain', 'success');
  } else await ctx.step('domain', 'skipped');

  await ctx.result({
    ...(domain && { url: `https://${domain}` }),
    notes: issuer ? [`在身份提供方登记回调地址 / Register this redirect URI: ${domain ? `https://${domain}` : 'https://<worker>.workers.dev'}/api/auth/callback`] : [],
  });
}
