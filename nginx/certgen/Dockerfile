FROM alpine:3.24
RUN apk add --no-cache openssl
COPY gen.sh /usr/local/bin/gen-cert
RUN chmod +x /usr/local/bin/gen-cert
ENTRYPOINT ["/usr/local/bin/gen-cert"]
