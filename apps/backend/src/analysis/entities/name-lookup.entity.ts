import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from "typeorm";

/**
 * Cached answers of the online name check (see NameLookupService). Shared between all users:
 * the same messy file name ("Cannibal Corpse Encased in Concrete") is looked up only once.
 */
@Entity("name_lookups")
@Index("UQ_name_lookups_key", ["lookupKey"], { unique: true })
export class NameLookup {
    @PrimaryGeneratedColumn("uuid")
    id!: string;

    /** Normalised request (query, split hint, cover flag). */
    @Column({ name: "lookup_key", type: "varchar", length: 700 })
    lookupKey!: string;

    @Column({ type: "varchar", length: 300, nullable: true })
    artist!: string | null;

    @Column({ type: "varchar", length: 300, nullable: true })
    title!: string | null;

    @Column({ type: "varchar", length: 16, nullable: true })
    source!: string | null;

    @CreateDateColumn({ name: "created_at", type: "timestamptz" })
    createdAt!: Date;
}
