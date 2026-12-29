# Dependency remediation preview

This isolated branch runs a network-enabled npm remediation experiment. It does not merge changes, run hosted database migrations, or deploy production. Generated npm manifests are reviewed and committed only after the high/critical audit gate and application checks pass.
