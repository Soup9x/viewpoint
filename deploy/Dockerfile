# Built from the ready-made folder that deploy/package.sh prepares, so the server never needs npm.
FROM node:24-bookworm-slim
LABEL com.havron.viewpoint=1
ENV NODE_ENV=production VIEWPOINT_DB=/data/viewpoint.db VIEWPOINT_CONTAINER=1 PORT=8080
WORKDIR /app
COPY app/ ./
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/session').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server/main.ts", "--lan"]
