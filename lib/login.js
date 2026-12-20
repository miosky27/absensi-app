// Isolated staging only. Never override an existing production admin from an env var.
function stagingCredentials(dataDir,env){
  if(dataDir!=='/tmp/erlys-staging-data'||env.ADMIN_EMAIL!=='staging@example.invalid'||!env.STAGING_ADMIN_PASSWORD)return null;
  return {adminEmail:env.ADMIN_EMAIL,adminPassword:env.STAGING_ADMIN_PASSWORD};
}
module.exports={stagingCredentials};
