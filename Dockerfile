# Run the bridge on a Raspberry Pi / NAS / any always-on box.
#   docker build -t jvc-remote .
#   docker run -d --name jvc-remote --network host -v jvc-remote-config:/app/data jvc-remote
# --network host is needed for SSDP discovery (UDP multicast) and so the TV sees a LAN address.
FROM node:22-alpine
WORKDIR /app
COPY package.json server.js remote-map.json ./
COPY lib ./lib
COPY public ./public
COPY ir ./ir
ENV NODE_ENV=production PORT=8765 HOST=0.0.0.0
# config.json lives in the volume so settings survive container updates
RUN mkdir -p /app/data && ln -s /app/data/config.json /app/config.json && chown -R node:node /app
VOLUME ["/app/data"]
EXPOSE 8765
USER node
CMD ["node", "server.js"]
