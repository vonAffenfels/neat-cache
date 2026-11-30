"use strict";

var Application = require("neat-base").Application;
var Module = require("neat-base").Module;
var {createClient} = require("redis");
var Promise = require("bluebird");
var crypto = require('crypto');
var request = require('request');
const apeStatus = require('ape-status');

module.exports = class Cache extends Module {

    static defaultConfig() {
        return {
            "enabled": false,
            "prefix": "prod_",
            "host": "localhost",
            "password": null,
            "port": 6379,
            "db": 0,
            "caches": {
                "default": {
                    "expires": 3600,
                },
            },
        };
    }

    init() {
        return new Promise(async (resolve, reject) => {
            this.log.debug("Initializing...");
            this.connected = false;
            let self = this;

            if (this.config.enabled) {
                let options = {
                    socket: {
                        host: this.config.host,
                        // retry_strategy: function (options) {
                        //     self.log.debug("Reconnecting to session redis in 1 second");
                        //     return 1000;
                        // },
                        port: this.config.port,
                    },
                    password: this.config.password,
                    database: this.config.db || 0,
                };

                if (!this.config.password) {
                    delete options.password;
                }

                this.redis = createClient(options);
                //Add error handlers before the connect. only then does the reconnect work properly
                this.redis.on("error", (err) => {
                    this.log.warn(err);
                });

                this.redis.on("connect", () => {
                    this.connected = true;
                    this.log.info("Redis Connected");
                });
                this.redis.on('reconnecting', () => this.log.info('client is reconnecting'));
                this.redis.on('ready', () => this.log.info('client is ready'));

                await this.redis.connect();
                apeStatus.redis(this.redis, "cache");

                this.redis.select(this.config.db);
            }

            resolve(this);
        });
    }

    getKeyFromObject(obj) {
        var hash = crypto.createHash("md5");
        hash.update(JSON.stringify(obj));
        hash.update(this.config.prefix);
        return hash.digest("hex");
    }

    getKeyFromString(str) {
        var hash = crypto.createHash("md5");
        hash.update(str);
        hash.update(this.config.prefix);
        return hash.digest("hex");
    }

    get(key) {
        return new Promise(async (resolve, reject) => {
            if (!this.config.enabled || !this.connected) {
                return resolve();
            }

            try {
                const val = await this.redis.get(key);
                if(val){
                    return resolve(JSON.parse(val));
                }

                resolve();
            } catch (e) {
                this.log.error(e);
                return resolve();
            }
        });
    }

    /**
     * Seconds until a key written with these options expires, or null for none.
     *
     * `options` is a number of seconds (neat-elements passes an element's `cache` setting as is), an object
     * with `expires`, or nothing; without a usable value the key gets `caches.default.expires`.
     * `debugCacheTTL` overrides all of them.
     */
    getTTL(options) {
        var candidates = [
            this.config.debugCacheTTL,
            options && typeof options === "object" ? options.expires : options,
            this.config.caches && this.config.caches.default && this.config.caches.default.expires,
        ];

        for (var candidate of candidates) {
            var seconds = parseInt(candidate, 10);
            if (seconds > 0) {
                return seconds;
            }
        }

        return null;
    }

    set(key, val, options) {
        return new Promise((resolve, reject) => {
            if (!this.config.enabled || !this.connected) {
                return resolve(val);
            }

            // Strings too: get() parses every value it reads.
            var jsonVal;
            try {
                jsonVal = JSON.stringify(val);
            } catch (e) {
                return reject(e);
            }

            // undefined (or a function) has no JSON form; redis would refuse to store it.
            if (jsonVal === undefined) {
                return resolve(val);
            }

            this.write(key, jsonVal, this.getTTL(options));

            return resolve(val);
        });
    }

    /**
     * Writes value and expiry in one command. Never rejects: the caller does not wait for the write, and
     * an unhandled rejection ends the process.
     */
    async write(key, jsonVal, ttl) {
        try {
            if (ttl) {
                await this.redis.set(key, jsonVal, {EX: ttl});
            } else {
                await this.redis.set(key, jsonVal);
            }
        } catch (e) {
            this.log.error("Error while writing cache key " + key + (ttl ? " with expire time " + ttl : "") + ": " + (e && e.toString()));
        }
    }

    clearVarnishCache(path) {
        return new Promise((resolve, reject) => {
            var url = Application.appConfigs.misc.url + path;

            this.log.debug("Purging Varnish cache of " + url);
            request({
                url: url,
                method: "PURGE",
            });
        });
    }

    clearPageCache(url) {
        this.log.debug("Clearing cache of " + url);
        return new Promise((resolve, reject) => {
            request({
                url: url + "?clearCache=true",
            });
        });
    }

    start() {
        return new Promise((resolve, reject) => {
            this.log.debug("Connecting...");
            return resolve(this);
        });
    }

    stop() {
        return new Promise((resolve, reject) => {
            this.log.debug("Stopping...");
            return resolve(this);
        });
    }

};
