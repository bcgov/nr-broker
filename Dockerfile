ARG REPO_LOCATION=
### --------------------------------- Build: OPA policies
# Compile the Rego policies into a bundle tar.gz containing policy.wasm.
ARG OPA_VERSION=1.23.0
FROM ${REPO_LOCATION}openpolicyagent/opa:${OPA_VERSION}-static AS opa
COPY opa/policies /policies

# The -static image has no shell; exec opa directly.
RUN ["/opa", "build", "-t", "wasm", "-b", "/policies", "-o", "/tmp/bundle.tar.gz"]

### --------------------------------- Build: App
FROM ${REPO_LOCATION}node:26-alpine AS builder
ARG NG_BUILD_CONFIG=

RUN npm i -g @nestjs/cli

WORKDIR /app
COPY . ./

### --------------------------------- Build: Backend
# Install packages and build
WORKDIR /app/api

RUN npm ci && \
    npm run build

# Keep only prod packages
RUN npm ci --omit=dev --no-audit

### --------------------------------- Build: Frontend
WORKDIR /app/ui

RUN npm ci
RUN npm run build -- --configuration development${NG_BUILD_CONFIG} && \
    mv dist/ui/browser dist-development

# Skip building test as it is currently same as production
# RUN npm run build -- --configuration test${NG_BUILD_CONFIG} && \
#     mv dist/ui/browser dist-test

RUN npm run build -- --configuration production${NG_BUILD_CONFIG} && \
    cp -R dist/ui/browser dist-test && \
    mv dist/ui/browser dist-production

### --------------------------------- Deployment container
FROM ${REPO_LOCATION}node:26-alpine
ARG ENVCONSUL_VERSION=0.13.3

LABEL org.opencontainers.image.description="NR Broker handles the business logic of authenticating and validating requests for automated processes to access secrets"
LABEL org.opencontainers.image.licenses=Apache-2.0

ADD https://releases.hashicorp.com/envconsul/${ENVCONSUL_VERSION}/envconsul_${ENVCONSUL_VERSION}_linux_amd64.zip /tmp/envconsul.zip
RUN unzip /tmp/envconsul.zip && \
    rm /tmp/envconsul.zip && \
    mv envconsul /usr/local/bin/

# Copy over app
WORKDIR /app
COPY --from=builder /app/api/node_modules ./node_modules
COPY --from=builder /app/api/dist ./dist
COPY --from=builder /app/api/env.hcl /config/envconsul/env.hcl

# Copy the default OPA policy bundle
COPY --from=opa /tmp/bundle.tar.gz /config/opa/bundle.tar.gz

COPY --from=builder /app/ui/dist-development ./ui-development
COPY --from=builder /app/ui/dist-test ./ui-test
COPY --from=builder /app/ui/dist-production ./ui-production

# Expose port - mostly a convention, for readability
EXPOSE 3000

VOLUME /config/envconsul

ENV NODE_ENV=production
# Default OPA policy bundle baked into the image; set OPA_WASM_URL to override
ENV OPA_WASM_FILE=/config/opa/bundle.tar.gz

# Start up command
ENTRYPOINT ["envconsul", "-config", "/config/envconsul/env.hcl", "node", "dist/main"]