# The contents of this file are subject to the Common Public Attribution License Version 1.0
# (the “License”); you may not use this file except in compliance with the License. You may
# obtain a copy of the License at https://github.com/zentrdev/zentr-drop/blob/main/LICENSE. The
# License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been
# added to cover use of software over a computer network and provide for limited attribution for
# the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit
# B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF
# ANY KIND, either express or implied. See the License for the specific language governing
# rights and limitations under the License.
# The Original Code is Zentr Drop.
# The Initial Developer of the Original Code is zentrdev. All portions of the code written by
# zentrdev are Copyright (c) 2026 zentrdev. All Rights Reserved.
FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY scripts/copy-static.mjs scripts/
COPY src src
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production SELF_HOSTED=true HOST=0.0.0.0 PORT=8788
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/dist dist
COPY package.json ./
COPY NOTICE.md LICENSE ./
RUN mkdir data && chown node:node data
USER node
VOLUME ["/app/data"]
EXPOSE 8788
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","dist/server.js"]
