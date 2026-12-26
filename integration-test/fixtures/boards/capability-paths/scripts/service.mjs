persephone.capabilities.handle("test.paths.echo", "echo", async ([value]) => ({ value }));
persephone.service.onChannel((channel) => channel.close());
