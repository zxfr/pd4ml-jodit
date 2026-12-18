'use strict';
// Jobs for the conversion thread, one at a time, each with a time limit. A job that runs over
// the limit ends with its thread (and the Java process behind it); the next one gets a new thread.
const path = require('path');
const { Worker } = require('worker_threads');

class Converter {
  constructor(config) {
    this.config = config;
    this.queue = [];
    this.current = null;
    this.worker = null;
    this.nextId = 1;
  }

  /** @returns {Promise<object>} the worker's result */
  run(kind, job) {
    return new Promise((resolve, reject) => {
      if (this.queue.length >= this.config.maxQueue) {
        reject(Object.assign(new Error('The converter is busy: try again in a moment'), { status: 503 }));
        return;
      }
      this.queue.push({ id: this.nextId++, kind, job, resolve, reject });
      this.next();
    });
  }

  next() {
    if (this.current || this.queue.length === 0) {
      return;
    }
    const task = this.current = this.queue.shift();
    if (!this.worker) {
      this.start();
    }
    task.timer = setTimeout(() => {
      this.fail(task, Object.assign(new Error('The conversion took longer than ' + this.config.timeoutSeconds + ' s and was stopped'), { status: 504 }));
    }, this.config.timeoutSeconds * 1000);
    this.worker.postMessage({ id: task.id, kind: task.kind, job: task.job });
  }

  start() {
    const worker = this.worker = new Worker(path.join(__dirname, 'worker.js'), { workerData: { config: this.config } });
    worker.on('message', message => {
      const task = this.current;
      if (!task || task.id !== message.id) {
        return;
      }
      clearTimeout(task.timer);
      this.current = null;
      if (message.error) {
        task.reject(Object.assign(new Error(message.error.message), { status: message.error.status, java: message.error.java }));
      } else {
        task.resolve(message.result);
      }
      this.next();
    });
    worker.on('error', e => {
      if (this.worker === worker && this.current) {
        this.fail(this.current, Object.assign(new Error('The converter failed: ' + e.message), { status: 500 }));
      }
    });
    worker.unref();
  }

  /** Ends the running task with an error and its thread with it. */
  fail(task, error) {
    clearTimeout(task.timer);
    const worker = this.worker;
    this.worker = null;
    this.current = null;
    if (worker) {
      worker.terminate();
    }
    task.reject(error);
    this.next();
  }

  close() {
    const worker = this.worker;
    this.worker = null;
    return worker ? worker.terminate() : Promise.resolve();
  }
}

module.exports = { Converter };
